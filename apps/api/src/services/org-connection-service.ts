import type { PutOrgConnectionRequest } from '@relay/contract';
import type {
  AuditRepository,
  OrgConnectionRepository,
  OrgConnectionSummary,
  OrgConnectionVersion,
  UnitOfWork,
} from '@relay/db';
import { connectionSecretRef, SecretsUnavailableError, type SecretCipher } from '@relay/engine';
import type { AuditSource } from '../lib/audit-source.js';
import type { Actor } from '../lib/permissions.js';
import { workspaceDataKey } from '../lib/workspace-key.js';
import { recordAudit } from './audit.js';
import { fail, ok, type Result } from './result.js';

export interface OrgConnectionRepositories {
  readonly orgConnections: OrgConnectionRepository;
  readonly audit: AuditRepository;
}

export interface OrgConnectionDetail {
  readonly summary: OrgConnectionSummary;
  readonly versions: readonly OrgConnectionVersion[];
}

export interface OrgConnectionService {
  /** Stores the org's next version; credentials are sealed under the org key, or kept. */
  put(
    actor: Actor | undefined,
    name: string,
    body: PutOrgConnectionRequest,
    source: AuditSource,
  ): Promise<Result<OrgConnectionDetail>>;
  list(actor: Actor | undefined): Promise<Result<readonly OrgConnectionSummary[]>>;
  get(actor: Actor | undefined, name: string): Promise<Result<OrgConnectionDetail>>;
  /** A repeat changes and records nothing, as for workspace connections. */
  setEnabled(
    actor: Actor | undefined,
    name: string,
    enabled: boolean,
    source: AuditSource,
  ): Promise<Result<OrgConnectionDetail>>;
}

const notOrgAdmin = () => fail('forbidden', 'An organization owner or admin is required');

/**
 * Connections of the org that owns the request's workspace (REQ-460 part four, D-3408). Only a
 * signed-in owner or admin of that org may read or change them; keys and the demo token carry no
 * person. Credentials are write-only. A write locks the org key row, then the connection row,
 * and appends its audit row to the acting workspace's trail in the same transaction.
 */
export function createOrgConnectionService(deps: {
  readonly uow: UnitOfWork<OrgConnectionRepositories>;
  readonly cipher: SecretCipher;
}): OrgConnectionService {
  const { cipher } = deps;
  const notFound = (name: string) => fail('not_found', `org connection ${name} not found`);

  /** Runs `fn` in one transaction once the actor is shown to be an owner or admin of the org. */
  function asOrgAdmin<T>(
    actor: Actor | undefined,
    fn: (repos: OrgConnectionRepositories, orgId: string) => Promise<Result<T>>,
  ): Promise<Result<T>> {
    if (actor?.kind !== 'session') return Promise.resolve(notOrgAdmin());
    return deps.uow.transaction(async (repos) => {
      const orgId = await repos.orgConnections.orgAdminOf(actor.userId);
      return orgId === null ? notOrgAdmin() : fn(repos, orgId);
    });
  }

  async function detail(
    conns: OrgConnectionRepository,
    name: string,
  ): Promise<OrgConnectionDetail | null> {
    const summary = await conns.get(name);
    return summary === null ? null : { summary, versions: await conns.versions(name) };
  }

  function secretsRequired(
    name: string,
    body: PutOrgConnectionRequest,
    current: OrgConnectionSummary | null,
  ): Result<never> | null {
    if (body.secrets !== undefined || (current !== null && current.type === body.type)) return null;
    return fail(
      'connection_secrets_required',
      current === null
        ? `org connection ${name} is new, so its secrets are required`
        : `org connection ${name} changes type from ${current.type} to ${body.type}, so its secrets are required`,
    );
  }

  return {
    async put(actor, name, body, source) {
      try {
        return await asOrgAdmin(actor, async ({ orgConnections, audit }, orgId) => {
          // Checked before the key so a request that can't succeed never waits on the key service.
          const missing = secretsRequired(name, body, await orgConnections.get(name));
          if (missing !== null) return missing;
          const { key, keyChange } = await workspaceDataKey(orgConnections, cipher, orgId);
          let added: OrgConnectionVersion;
          try {
            const current = await orgConnections.lock(name);
            const stillMissing = secretsRequired(name, body, current);
            if (stillMissing !== null) return stillMissing;
            const version = current === null ? 1 : current.currentVersion + 1;
            let kept: number | null = null;
            if (body.secrets === undefined && current !== null) {
              const versions = await orgConnections.versions(name);
              kept =
                versions.find((v) => v.version === current.currentVersion)?.secretsFrom ?? null;
              if (kept === null)
                throw new Error(
                  `org connection ${name} has no version ${String(current.currentVersion)}`,
                );
            }
            added = await orgConnections.addVersion({
              name,
              version,
              type: body.type,
              config: Object.fromEntries(
                Object.entries(body.config).filter(
                  (e): e is [string, string] => typeof e[1] === 'string',
                ),
              ),
              allowedOrigins: body.allowed_origins,
              idempotency: body.idempotency ?? current?.idempotency ?? 'unknown',
              secrets:
                kept === null
                  ? {
                      kind: 'own',
                      // Bound to the org, so it never opens as a workspace's connection.
                      ciphertext: cipher.seal(
                        key,
                        connectionSecretRef(orgId, name, version),
                        JSON.stringify(body.secrets),
                      ),
                    }
                  : { kind: 'borrow', from: kept },
            });
          } finally {
            key.fill(0);
          }
          await recordAudit(audit, source, {
            area: 'secrets',
            action: 'org_connection_version_added',
            targetType: 'org_connection',
            targetId: name,
            summary: {
              org_id: orgId,
              version: added.version,
              type: added.type,
              allowed_origins: added.allowedOrigins,
              idempotency: added.idempotency,
              secrets_changed: added.secretsFrom === added.version,
              ...(keyChange === null ? {} : { org_key: keyChange }),
            },
          });
          const after = await detail(orgConnections, name);
          if (after === null) throw new Error(`org connection ${name} vanished after its write`);
          return ok(after);
        });
      } catch (err) {
        if (err instanceof SecretsUnavailableError)
          return fail(
            'secrets_unavailable',
            'the secrets key service is unavailable; try again later',
          );
        throw err;
      }
    },

    list: (actor) =>
      asOrgAdmin(actor, async ({ orgConnections }) => ok(await orgConnections.list())),

    get: (actor, name) =>
      asOrgAdmin(actor, async ({ orgConnections }) => {
        const found = await detail(orgConnections, name);
        return found === null ? notFound(name) : ok(found);
      }),

    setEnabled: (actor, name, enabled, source) =>
      asOrgAdmin(actor, async ({ orgConnections, audit }, orgId) => {
        const current = await orgConnections.lock(name);
        if (current === null) return notFound(name);
        if ((current.status === 'disabled') === !enabled) {
          const same = await detail(orgConnections, name);
          if (same === null) throw new Error(`org connection ${name} vanished under its lock`);
          return ok(same);
        }
        const status = enabled ? 'unchecked' : 'disabled';
        await orgConnections.setStatus(name, status);
        await recordAudit(audit, source, {
          area: 'secrets',
          action: enabled ? 'org_connection_enabled' : 'org_connection_disabled',
          targetType: 'org_connection',
          targetId: name,
          summary: { org_id: orgId, before: { status: current.status }, after: { status } },
        });
        const after = await detail(orgConnections, name);
        if (after === null) throw new Error(`org connection ${name} vanished after its write`);
        return ok(after);
      }),
  };
}
