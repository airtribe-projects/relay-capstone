import type {
  KekTargets,
  AuditRepository,
  OrgKeyRepository,
  UnitOfWork,
  WorkspaceKeyRepository,
} from '@relay/db';
import { SecretIntegrityError, SecretsUnavailableError, type SecretCipher } from '@relay/engine';
import { CLI_SOURCE } from '../lib/audit-source.js';
import { recordAudit } from './audit.js';

export interface RewrapRepositories {
  readonly workspaceKeys: WorkspaceKeyRepository;
  /** The audit writer for one workspace: each moved key is recorded where it lives (REQ-215). */
  readonly auditIn: (workspaceId: string) => AuditRepository;
}

export interface RewrapReport {
  readonly rewrapped: number;
  /** Workspaces whose key didn't unwrap under any configured KEK; they keep their old wrap. */
  readonly failed: readonly string[];
  /**
   * Keys still not under the current KEK once the run ends: the failed ones, plus any another
   * rewrap held while this one passed. Zero means the previous KEK can be retired.
   */
  readonly remaining: number;
}

/**
 * Moves every workspace key to the current KEK after a rotation (REQ-223, RUNBOOK "Secrets KEK
 * rotation"). The data keys don't change, so no secret is re-encrypted and no run notices. Each
 * batch is one short transaction; a row another rewrap holds is skipped, and a second run picks
 * up whatever is left, which `remaining` counts. Safe to run again at any time.
 */
export async function rewrapWorkspaceKeys(deps: {
  readonly uow: UnitOfWork<RewrapRepositories>;
  readonly cipher: SecretCipher;
  /** The orgs that have their own KEK (REQ-763), by org id; the rest go to the install's. */
  readonly orgsWithKek?: readonly string[];
  /** Only this org's keys: one org's rotation (REQ-763). */
  readonly orgId?: string;
  readonly batch?: number;
}): Promise<RewrapReport> {
  const { cipher, orgId } = deps;
  const orgs: Record<string, string> = {};
  for (const org of deps.orgsWithKek ?? [])
    orgs[org] = cipher.kekIdFor?.(org) ?? cipher.currentKekId;
  const targets: KekTargets = { install: cipher.currentKekId, orgs };
  const targetOf = (org: string): string => orgs[org] ?? cipher.currentKekId;
  const batch = deps.batch ?? 100;
  let after = '';
  let rewrapped = 0;
  const failed: string[] = [];
  for (;;) {
    const res = await deps.uow.transaction(async ({ workspaceKeys, auditIn }) => {
      const stale = await workspaceKeys.lockStale(targets, after, batch, orgId);
      let done = 0;
      const unopened: string[] = [];
      for (const key of stale) {
        let dataKey: Buffer;
        try {
          dataKey = await cipher.unwrap(key.workspaceId, key);
        } catch (err) {
          if (!(err instanceof SecretsUnavailableError || err instanceof SecretIntegrityError))
            throw err;
          unopened.push(key.workspaceId);
          continue;
        }
        try {
          if (
            await workspaceKeys.rewrap(
              key,
              await cipher.rewrap(key.workspaceId, dataKey, key.orgId),
            )
          ) {
            done += 1;
            await recordAudit(auditIn(key.workspaceId), CLI_SOURCE, {
              area: 'secrets',
              action: 'key_rewrapped',
              targetType: 'workspace',
              targetId: key.workspaceId,
              summary: {
                before: { kek_id: key.kekId },
                after: { kek_id: targetOf(key.orgId) },
              },
            });
          }
        } finally {
          dataKey.fill(0);
        }
      }
      return { ok: true, last: stale.at(-1)?.workspaceId ?? null, done, unopened };
    });
    rewrapped += res.done;
    failed.push(...res.unopened);
    if (res.last === null) {
      const remaining = await deps.uow.transaction(async ({ workspaceKeys }) => ({
        ok: true,
        n: await workspaceKeys.countStale(targets, orgId),
      }));
      return { rewrapped, failed, remaining: remaining.n };
    }
    after = res.last;
  }
}

export interface OrgRewrapRepositories {
  readonly orgKeys: OrgKeyRepository;
  /** The audit writer for one workspace: an org key's move is recorded in its org's first. */
  readonly auditIn: (workspaceId: string) => AuditRepository;
}

/** As RewrapReport, by org: the org keys moved, those that didn't unwrap, and those left. */
export interface OrgRewrapReport {
  readonly rewrapped: number;
  readonly failed: readonly string[];
  readonly remaining: number;
}

/**
 * Moves every org data key (REQ-460 part four) to its target KEK, as rewrapWorkspaceKeys does for
 * workspace keys: batches of short transactions, held rows skipped and counted in `remaining`.
 * An org key is wrapped bound to its org id, so `cipher` is called with the org id where it
 * takes a workspace's.
 */
export async function rewrapOrgKeys(deps: {
  readonly uow: UnitOfWork<OrgRewrapRepositories>;
  readonly cipher: SecretCipher;
  readonly orgsWithKek?: readonly string[];
  readonly orgId?: string;
  readonly batch?: number;
}): Promise<OrgRewrapReport> {
  const { cipher, orgId } = deps;
  const orgs: Record<string, string> = {};
  for (const org of deps.orgsWithKek ?? [])
    orgs[org] = cipher.kekIdFor?.(org) ?? cipher.currentKekId;
  const targets: KekTargets = { install: cipher.currentKekId, orgs };
  const batch = deps.batch ?? 100;
  let after = '';
  let rewrapped = 0;
  const failed: string[] = [];
  for (;;) {
    const res = await deps.uow.transaction(async ({ orgKeys, auditIn }) => {
      const stale = await orgKeys.lockStale(targets, after, batch, orgId);
      let done = 0;
      const unopened: string[] = [];
      for (const key of stale) {
        let dataKey: Buffer;
        try {
          dataKey = await cipher.unwrap(key.orgId, key);
        } catch (err) {
          if (!(err instanceof SecretsUnavailableError || err instanceof SecretIntegrityError))
            throw err;
          unopened.push(key.orgId);
          continue;
        }
        try {
          const next = await cipher.rewrap(key.orgId, dataKey, key.orgId);
          if (await orgKeys.rewrap(key, next)) {
            done += 1;
            const workspaceId = await orgKeys.auditWorkspace(key.orgId);
            if (workspaceId !== null)
              await recordAudit(auditIn(workspaceId), CLI_SOURCE, {
                area: 'secrets',
                action: 'org_key_rewrapped',
                targetType: 'org',
                targetId: key.orgId,
                summary: { before: { kek_id: key.kekId }, after: { kek_id: next.kekId } },
              });
          }
        } finally {
          dataKey.fill(0);
        }
      }
      return { ok: true, last: stale.at(-1)?.orgId ?? null, done, unopened };
    });
    rewrapped += res.done;
    failed.push(...res.unopened);
    if (res.last === null) {
      const remaining = await deps.uow.transaction(async ({ orgKeys }) => ({
        ok: true,
        n: await orgKeys.countStale(targets, orgId),
      }));
      return { rewrapped, failed, remaining: remaining.n };
    }
    after = res.last;
  }
}
