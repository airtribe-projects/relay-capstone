import type {
  Connection,
  ConnectionList,
  ErrorBody,
  PutOrgConnectionRequest,
} from '@relay/contract';
import type { AuditSource } from '../lib/audit-source.js';
import type { Actor } from '../lib/permissions.js';
import type { Logger } from '../observability/logger.js';
import type { OrgConnectionService } from '../services/org-connection-service.js';
import { toSummary, toWire } from './connection-wire.js';
import { SUCCESS_STATUS, toErrorResult, type HttpResult } from './http-result.js';

export interface OrgConnectionController {
  put(
    actor: Actor | undefined,
    name: string,
    body: PutOrgConnectionRequest,
    log: Logger,
    source: AuditSource,
  ): Promise<HttpResult<Connection | ErrorBody>>;
  list(actor: Actor | undefined): Promise<HttpResult<ConnectionList | ErrorBody>>;
  get(actor: Actor | undefined, name: string): Promise<HttpResult<Connection | ErrorBody>>;
  setEnabled(
    actor: Actor | undefined,
    name: string,
    enabled: boolean,
    log: Logger,
    source: AuditSource,
  ): Promise<HttpResult<Connection | ErrorBody>>;
}

/** Org connections answer in the workspace connection's shape (REQ-460 part four). */
export function createOrgConnectionController(
  service: OrgConnectionService,
): OrgConnectionController {
  return {
    async put(actor, name, body, log, source) {
      const res = await service.put(actor, name, body, source);
      if (!res.ok) {
        if (res.error.code === 'secrets_unavailable')
          log.error(
            { connection_name: name },
            "org key can't be unwrapped or wrapped: check RELAY_SECRETS_KEK, RELAY_SECRETS_KEK_PREVIOUS and the key service",
          );
        return toErrorResult(res.error);
      }
      // Name, version and type only: credentials never reach a log.
      log.info(
        {
          connection_name: name,
          connection_scope: 'org',
          connection_version: res.value.summary.currentVersion,
          connection_type: res.value.summary.type,
        },
        'org connection version stored',
      );
      return { status: SUCCESS_STATUS.putConnection, body: toWire(res.value) };
    },
    async list(actor) {
      const res = await service.list(actor);
      if (!res.ok) return toErrorResult(res.error);
      return {
        status: SUCCESS_STATUS.listConnections,
        body: { connections: res.value.map(toSummary) },
      };
    },
    async get(actor, name) {
      const res = await service.get(actor, name);
      if (!res.ok) return toErrorResult(res.error);
      return { status: SUCCESS_STATUS.getConnection, body: toWire(res.value) };
    },
    async setEnabled(actor, name, enabled, log, source) {
      const res = await service.setEnabled(actor, name, enabled, source);
      if (!res.ok) return toErrorResult(res.error);
      log.info(
        {
          connection_name: name,
          connection_scope: 'org',
          connection_status: res.value.summary.status,
        },
        enabled ? 'org connection enabled' : 'org connection disabled',
      );
      return { status: SUCCESS_STATUS.setConnectionEnabled, body: toWire(res.value) };
    },
  };
}
