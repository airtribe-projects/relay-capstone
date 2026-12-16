import {
  createSsrfGuardedAgent,
  exchange,
  exchangeAuthorizationCode,
  fetchClientCredentialsToken,
  listMcpTools,
  type ExchangeOptions,
} from '@relay/clients';
import type { Kysely } from 'kysely';
import {
  createAuditRepository,
  createConnectionGrantRepository,
  createConnectionRepository,
  createOrgConnectionRepository,
  createSecretRepository,
  createUnitOfWork,
  type ConnectionRepository,
  type Database,
  type OrgConnectionRepository,
  type UnitOfWork,
  type UnitOfWorkOptions,
  type WorkspaceScope,
} from '@relay/db';
import { mcpToolNames } from '@relay/contract';
import { UpstreamError, type McpConnectionView, type SecretCipher } from '@relay/engine';
import type { RouteRegistrar } from '../app.js';
import type { Wiring } from '../wiring.js';
import { shutdownSignal } from '../shutdown-signal.js';
import { currentScope, currentWorkspaceId } from '../tenancy/request-tenant.js';
import {
  createConnectionService,
  type ConnectionProbe,
  type ConnectionTokenProbe,
  type McpToolsProbe,
} from '../services/connection-service.js';
import {
  createConnectionConsentService,
  type CodeExchange,
} from '../services/connection-consent-service.js';
import { createConnectionController } from '../controllers/connection-controller.js';
import { createConnectionConsentController } from '../controllers/connection-consent-controller.js';
import { connectionRoutes } from '../routes/connection-routes.js';
import { createOrgConnectionService } from '../services/org-connection-service.js';
import { createOrgConnectionController } from '../controllers/org-connection-controller.js';
import { orgConnectionRoutes } from '../routes/org-connection-routes.js';

/** A connection check's whole budget: connect, send and read the status (REQ-460). */
const CONNECTION_CHECK_TIMEOUT_MS = 5_000;
// A check reads the status only; the body is drained up to this and dropped.
export const CONNECTION_CHECK_MAX_BYTES = 65_536;
// A server's tool list carries every input schema, so it gets more room than a check's GET.
const MCP_CHECK_MAX_BYTES = 1_048_576;

/**
 * A connection check's GET (REQ-460, D-1274): through `dispatcher` (the SSRF guard), no
 * redirects, a 5 s budget, and the body read only to be dropped.
 */
export function createConnectionProbe(
  dispatcher: ExchangeOptions['dispatcher'],
  timeoutMs = CONNECTION_CHECK_TIMEOUT_MS,
): ConnectionProbe {
  return async ({ url, headers }) => {
    try {
      const res = await exchange(
        { method: 'GET', url, headers },
        {
          timeoutMs,
          maxResponseBytes: CONNECTION_CHECK_MAX_BYTES,
          signal: shutdownSignal,
          dispatcher,
        },
      );
      return { kind: 'response', status: res.status };
    } catch (err) {
      if (err instanceof UpstreamError) return { kind: 'failed', code: err.code };
      throw err;
    }
  };
}

/** A check's tools/list on an MCP server (REQ-470): the same guard and budget as the GET. */
export function createMcpToolsProbe(
  dispatcher: ExchangeOptions['dispatcher'],
  timeoutMs = CONNECTION_CHECK_TIMEOUT_MS,
): McpToolsProbe {
  return async (server) => {
    try {
      const tools = await listMcpTools(server, {
        timeoutMs,
        maxResponseBytes: MCP_CHECK_MAX_BYTES,
        signal: shutdownSignal,
        dispatcher,
      });
      return { kind: 'tools', names: tools.map((t) => t.name) };
    } catch (err) {
      if (!(err instanceof UpstreamError)) throw err;
      return err.code === 'upstream_http' && err.status !== undefined
        ? { kind: 'failed', error: `HTTP ${String(err.status)}`, status: err.status }
        : { kind: 'failed', error: err.code };
    }
  };
}

/**
 * What publish needs of each connection an agent's MCP tools name (REQ-470): its type and tool
 * allowlist now, or null when it's missing or disabled. Never its credentials.
 */
export function mcpConnectionViews(
  uow: UnitOfWork<{ connections: Pick<ConnectionRepository, 'current'> }>,
): (names: readonly string[]) => Promise<Record<string, McpConnectionView | null>> {
  return async (names) => {
    const res = await uow.transaction(async ({ connections }) => {
      const views: Record<string, McpConnectionView | null> = {};
      for (const name of names) {
        const c = await connections.current(name);
        views[name] =
          c === null || c.status === 'disabled'
            ? null
            : { type: c.type, tools: mcpToolNames(c.config['tools']) };
      }
      return { ok: true, views };
    });
    return res.views;
  };
}

/** A check's token call (REQ-466): the same guard and budget as the check's own GET. */
export function createConnectionTokenProbe(
  dispatcher: ExchangeOptions['dispatcher'],
  timeoutMs = CONNECTION_CHECK_TIMEOUT_MS,
): ConnectionTokenProbe {
  return async (config, clientSecret) => {
    try {
      const issued = await fetchClientCredentialsToken(config, clientSecret, {
        timeoutMs,
        signal: shutdownSignal,
        dispatcher,
      });
      return { kind: 'token', token: issued.accessToken };
    } catch (err) {
      if (!(err instanceof UpstreamError)) throw err;
      return {
        kind: 'failed',
        error:
          err.code === 'upstream_http' && err.status !== undefined
            ? `HTTP ${String(err.status)}`
            : err.code,
      };
    }
  };
}

export function connectionRoutesFor(
  w: Wiring,
  cipher: SecretCipher,
  hooks: UnitOfWorkOptions,
  mcp: boolean,
): RouteRegistrar {
  const uow = createUnitOfWork(
    w.db,
    (ex) => ({
      connections: createConnectionRepository(ex, currentScope()),
      secrets: createSecretRepository(ex, currentScope()),
      audit: createAuditRepository(ex, currentScope()),
      grants: createConnectionGrantRepository(ex),
    }),
    hooks,
  );
  const service = createConnectionService({
    uow,
    cipher,
    workspaceId: currentWorkspaceId,
    probe:
      w.connectionProbe ??
      createConnectionProbe(createSsrfGuardedAgent({ allow: [], deny: w.ssrfDeny ?? [] })),
    tokenProbe:
      w.connectionTokenProbe ??
      createConnectionTokenProbe(createSsrfGuardedAgent({ allow: [], deny: w.ssrfDeny ?? [] })),
    mcp,
    mcpProbe:
      w.mcpToolsProbe ??
      createMcpToolsProbe(createSsrfGuardedAgent({ allow: [], deny: w.ssrfDeny ?? [] })),
  });
  const consent = createConnectionConsentService({
    uow,
    cipher,
    workspaceId: currentWorkspaceId,
    publicUrl: w.publicUrl ?? null,
    exchange:
      w.connectionCodeExchange ??
      createConnectionCodeExchange(createSsrfGuardedAgent({ allow: [], deny: w.ssrfDeny ?? [] })),
  });
  return connectionRoutes(
    createConnectionController(service),
    createConnectionConsentController(consent, service, w.publicUrl ?? null),
  );
}

/** What a trigger pins from: the workspace's connections, then its org's (REQ-460 part four). */
export function triggerConnectionRepositories(
  ex: Kysely<Database>,
  scope: WorkspaceScope,
): {
  readonly connections: ConnectionRepository;
  readonly orgConnections: OrgConnectionRepository;
} {
  return {
    connections: createConnectionRepository(ex, scope),
    orgConnections: createOrgConnectionRepository(ex, scope),
  };
}

/** The org connection routes (REQ-460 part four), on the request's workspace like the rest. */
export function orgConnectionRoutesFor(
  w: Wiring,
  cipher: SecretCipher,
  hooks: UnitOfWorkOptions,
): RouteRegistrar {
  const uow = createUnitOfWork(
    w.db,
    (ex) => ({
      orgConnections: createOrgConnectionRepository(ex, currentScope()),
      audit: createAuditRepository(ex, currentScope()),
    }),
    hooks,
  );
  return orgConnectionRoutes(
    createOrgConnectionController(createOrgConnectionService({ uow, cipher })),
  );
}

/** The consent callback's code exchange, through the SSRF guard with the check's budget. */
export function createConnectionCodeExchange(
  dispatcher: ExchangeOptions['dispatcher'],
  timeoutMs = CONNECTION_CHECK_TIMEOUT_MS,
): CodeExchange {
  return async (config, clientSecret, grant) => {
    try {
      const issued = await exchangeAuthorizationCode(config, clientSecret, grant, {
        timeoutMs,
        signal: shutdownSignal,
        dispatcher,
      });
      return {
        kind: 'tokens',
        accessToken: issued.accessToken,
        expiresInSeconds: issued.expiresInSeconds,
        refreshToken: issued.refreshToken ?? null,
      };
    } catch (err) {
      if (!(err instanceof UpstreamError)) throw err;
      return {
        kind: 'failed',
        error:
          err.code === 'upstream_http' && err.status !== undefined
            ? `HTTP ${String(err.status)}`
            : err.code,
      };
    }
  };
}
