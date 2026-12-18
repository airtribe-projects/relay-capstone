import type {
  AuditRepository,
  SecretRepository,
  SecretSummary,
  SecretVersion,
  UnitOfWork,
} from '@relay/db';
import { SecretsUnavailableError, type SecretCipher } from '@relay/engine';
import type { AuditSource } from '../lib/audit-source.js';
import { recordAudit } from './audit.js';
import { workspaceDataKey } from '../lib/workspace-key.js';
import { fail, ok, type Result } from './result.js';
import { workspaceOf, type WorkspaceRef } from '../tenancy/request-tenant.js';

/** A version as controllers see it; they never import the db package. */
export type SecretVersionView = SecretVersion;
export type SecretSummaryView = SecretSummary;

export interface SecretRepositories {
  readonly secrets: SecretRepository;
  readonly audit: AuditRepository;
}

export interface SecretDetail {
  readonly name: string;
  readonly currentVersion: number | null;
  readonly versions: readonly SecretVersionView[];
}

export type PutOutcome =
  | { readonly kind: 'kept'; readonly version: number }
  | { readonly kind: 'added'; readonly added: SecretVersionView };

export interface SecretService {
  /** Stores `value` as the next version of `name`; earlier versions are untouched. */
  put(name: string, value: string, source: AuditSource): Promise<Result<SecretVersionView>>;
  /** `put` unless `name` has an active version, checked under the key lock; then that one is kept. */
  putIfAbsent(name: string, value: string, source: AuditSource): Promise<Result<PutOutcome>>;
  list(): Promise<Result<readonly SecretSummaryView[]>>;
  get(name: string): Promise<Result<SecretDetail>>;
  /** Revoking a revoked version answers with it as it is (`revoked` false). */
  revoke(
    name: string,
    version: number,
    source: AuditSource,
  ): Promise<Result<{ readonly record: SecretVersionView; readonly revoked: boolean }>>;
}

/**
 * Secret management for the api's workspace (REQ-223, D-310). Values are write-only: nothing
 * here returns or logs one. Each write is one transaction that locks the workspace key row, so
 * versions in a workspace are numbered one writer at a time. Wrapping runs inside that
 * transaction; the local cipher is CPU only, and a KMS one must keep the call short.
 */
export function createSecretService(deps: {
  readonly uow: UnitOfWork<SecretRepositories>;
  readonly cipher: SecretCipher;
  readonly workspaceId: WorkspaceRef;
}): SecretService {
  const { cipher } = deps;
  // Read when used, so each request acts in its own workspace (REQ-711).
  const ws = (): string => workspaceOf(deps.workspaceId);
  const notFound = (name: string) => fail('not_found', `secret ${name} not found`);

  const dataKey = (secrets: SecretRepository) => workspaceDataKey(secrets, cipher, ws());

  async function write(
    name: string,
    value: string,
    source: AuditSource,
    ifAbsent: boolean,
  ): Promise<Result<PutOutcome>> {
    try {
      const res = await deps.uow.transaction(async ({ secrets, audit }) => {
        // Checked after a lock so a writer that got there first is seen. Not ok, so a key
        // rewrap on the way rolls back with it rather than going unaudited.
        const keptVersion = async () =>
          (await secrets.versions(name)).find((v) => v.status === 'active')?.version;
        // With a key row, its lock is enough: a kept secret then needs no usable key.
        const locked = ifAbsent ? await secrets.lockKey() : null;
        if (locked !== null) {
          const kept = await keptVersion();
          if (kept !== undefined) return { ok: false as const, kept };
        }
        const { key, keyChange } = await dataKey(secrets);
        let added: SecretVersionView;
        try {
          // With no key row yet, the first writer's insert is what this one waited on.
          const kept = ifAbsent && locked === null ? await keptVersion() : undefined;
          if (kept !== undefined) return { ok: false as const, kept };
          const version = await secrets.nextVersion(name);
          const sealed = cipher.seal(key, { workspaceId: ws(), name, version }, value);
          added = await secrets.addVersion(name, version, sealed);
        } finally {
          key.fill(0);
        }
        // REQ-215: the name and version, and any key change; the value never.
        await recordAudit(audit, source, {
          area: 'secrets',
          action: 'version_added',
          targetType: 'secret',
          targetId: name,
          summary: {
            version: added.version,
            ...(keyChange === null ? {} : { workspace_key: keyChange }),
          },
        });
        return ok(added);
      });
      if ('kept' in res) return ok({ kind: 'kept', version: res.kept });
      return res.ok ? ok({ kind: 'added', added: res.value }) : res;
    } catch (err) {
      if (err instanceof SecretsUnavailableError)
        return fail(
          'secrets_unavailable',
          'the secrets key service is unavailable; try again later',
        );
      throw err;
    }
  }

  return {
    async put(name, value, source) {
      const res = await write(name, value, source, false);
      if (!res.ok) return res;
      // Without ifAbsent nothing is kept, so this is always the new version.
      return res.value.kind === 'added'
        ? ok(res.value.added)
        : fail('internal_error', 'a put kept a version');
    },

    putIfAbsent: (name, value, source) => write(name, value, source, true),

    list: () => deps.uow.transaction(async ({ secrets }) => ok(await secrets.list())),

    get: (name) =>
      deps.uow.transaction(async ({ secrets }) => {
        const versions = await secrets.versions(name);
        if (versions.length === 0) return notFound(name);
        const active = versions.find((v) => v.status === 'active');
        return ok({ name, currentVersion: active?.version ?? null, versions });
      }),

    revoke: (name, version, source) =>
      deps.uow.transaction(async ({ secrets, audit }) => {
        const outcome = await secrets.revoke(name, version);
        if (outcome === 'not_found')
          return fail('not_found', `secret ${name} has no version ${String(version)}`);
        const record = (await secrets.versions(name)).find((v) => v.version === version);
        if (record === undefined) return notFound(name);
        const revoked = outcome === 'revoked';
        // A repeat revoke changed nothing, so it has nothing to record.
        if (revoked)
          await recordAudit(audit, source, {
            area: 'secrets',
            action: 'version_revoked',
            targetType: 'secret',
            targetId: name,
            summary: { version, before: { status: 'active' }, after: { status: 'revoked' } },
          });
        return ok({ record, revoked });
      }),
  };
}
