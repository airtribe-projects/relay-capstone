import { WorkspaceKeyShreddedError } from '@relay/engine';
import { sql, type Kysely } from 'kysely';
import type {
  ConnectionIdempotencyColumn,
  ConnectionStatusColumn,
  Database,
} from '../schema/tables.js';
import type { OrgConnectionTypeColumn } from '../schema/org-connection-tables.js';
import type { PinnedConnection } from './connection-repository.js';
import type { WorkspaceKey } from './secret-repository.js';
import type { WorkspaceScope } from './tenancy.js';

export type OrgConnectionType = OrgConnectionTypeColumn;

export interface OrgConnectionSummary {
  readonly name: string;
  readonly type: OrgConnectionType;
  readonly status: ConnectionStatusColumn;
  readonly currentVersion: number;
  readonly allowedOrigins: readonly string[];
  readonly idempotency: ConnectionIdempotencyColumn;
  readonly lastCheckedAt: Date | null;
  readonly lastError: string | null;
  readonly updatedAt: Date;
}

/** A version's metadata; its sealed credentials never leave the repository through the api. */
export interface OrgConnectionVersion {
  readonly version: number;
  readonly type: OrgConnectionType;
  readonly config: Readonly<Record<string, string>>;
  readonly allowedOrigins: readonly string[];
  readonly idempotency: ConnectionIdempotencyColumn;
  readonly secretsFrom: number;
  readonly createdAt: Date;
}

export interface NewOrgConnectionVersion {
  readonly name: string;
  readonly version: number;
  readonly type: OrgConnectionType;
  readonly config: Readonly<Record<string, string>>;
  readonly allowedOrigins: readonly string[];
  readonly idempotency: ConnectionIdempotencyColumn;
  readonly secrets:
    | { readonly kind: 'own'; readonly ciphertext: Buffer }
    | { readonly kind: 'borrow'; readonly from: number };
}

/** What the trigger pins for a name: which scope serves it and at which version (D-3409). */
export interface ScopedVersion {
  readonly scope: 'workspace' | 'org';
  readonly version: number;
}

/**
 * The connections of the org that owns the api's workspace (REQ-460 part four). The org comes
 * from the workspace, never from the caller, and RLS holds the api to it as well. Writers lock
 * the org key row first, then the connection row, as workspace connections lock theirs.
 */
export interface OrgConnectionRepository {
  /** The workspace's org. */
  orgId(): Promise<string>;
  /** The workspace's org when `userId` is one of its owners or admins; null otherwise. */
  orgAdminOf(userId: string): Promise<string | null>;
  /** The org key, locked until the transaction ends; null when the org has none. */
  lockKey(): Promise<WorkspaceKey | null>;
  /** Stores `key` unless a concurrent writer stored one first; returns the stored one, locked. */
  createKey(key: WorkspaceKey): Promise<WorkspaceKey>;
  /** Replaces the wrapped form after a KEK rotation; the data key itself is unchanged. */
  rewrapKey(key: WorkspaceKey): Promise<void>;
  lock(name: string): Promise<OrgConnectionSummary | null>;
  addVersion(v: NewOrgConnectionVersion): Promise<OrgConnectionVersion>;
  setStatus(name: string, status: ConnectionStatusColumn): Promise<void>;
  list(): Promise<readonly OrgConnectionSummary[]>;
  get(name: string): Promise<OrgConnectionSummary | null>;
  /** Every version, newest first; empty when there is no such connection. */
  versions(name: string): Promise<readonly OrgConnectionVersion[]>;
  /**
   * For the trigger: each name the workspace or its org serves, a workspace connection first in
   * any status (REQ-450's pickByProvider rule). A disabled one serves nothing, so the name is
   * missing; it never falls through to the org's.
   */
  resolve(names: readonly string[]): Promise<ReadonlyMap<string, ScopedVersion>>;
}

const SUMMARY_COLUMNS = [
  'c.name',
  'c.type',
  'c.status',
  'c.current_version',
  'v.allowed_origins',
  'v.idempotency',
  'c.last_checked_at',
  'c.last_error',
  'c.updated_at',
] as const;

const VERSION_COLUMNS = [
  'version',
  'type',
  'config',
  'allowed_origins',
  'idempotency',
  'secrets_from',
  'created_at',
] as const;

interface VersionRow {
  version: number;
  type: OrgConnectionType;
  config: Record<string, string>;
  allowed_origins: string[];
  idempotency: ConnectionIdempotencyColumn;
  secrets_from: number;
  created_at: Date;
}

const toVersion = (r: VersionRow): OrgConnectionVersion => ({
  version: r.version,
  type: r.type,
  config: r.config,
  allowedOrigins: r.allowed_origins,
  idempotency: r.idempotency,
  secretsFrom: r.secrets_from,
  createdAt: r.created_at,
});

type KeyRow = { kek_id: string; wrapped_key: Buffer; shredded_at: Date | null };

function liveKey(orgId: string, row: KeyRow | undefined): WorkspaceKey | null {
  if (row === undefined) return null;
  if (row.shredded_at !== null) throw new WorkspaceKeyShreddedError(orgId);
  return { kekId: row.kek_id, wrappedKey: row.wrapped_key };
}

export function createOrgConnectionRepository(
  db: Kysely<Database>,
  scope: WorkspaceScope,
): OrgConnectionRepository {
  const ws = scope.workspaceId;
  const scopedOrg = db.selectFrom('workspaces').select('org_id').where('id', '=', ws);

  const summaries = () =>
    db
      .selectFrom('org_connections as c')
      .innerJoin('org_connection_versions as v', (j) =>
        j
          .onRef('v.org_id', '=', 'c.org_id')
          .onRef('v.name', '=', 'c.name')
          .onRef('v.version', '=', 'c.current_version'),
      )
      .select(SUMMARY_COLUMNS)
      .where('c.org_id', 'in', scopedOrg);

  type SummaryRow = Awaited<ReturnType<ReturnType<typeof summaries>['execute']>>[number];
  const toSummary = (r: SummaryRow): OrgConnectionSummary => ({
    name: r.name,
    type: r.type,
    status: r.status,
    currentVersion: r.current_version,
    allowedOrigins: r.allowed_origins,
    idempotency: r.idempotency,
    lastCheckedAt: r.last_checked_at,
    lastError: r.last_error,
    updatedAt: r.updated_at,
  });

  async function get(name: string): Promise<OrgConnectionSummary | null> {
    const row = await summaries().where('c.name', '=', name).executeTakeFirst();
    return row === undefined ? null : toSummary(row);
  }

  async function orgId(): Promise<string> {
    return (await scopedOrg.executeTakeFirstOrThrow()).org_id;
  }

  async function lockKey(): Promise<WorkspaceKey | null> {
    const org = await orgId();
    const row = await db
      .selectFrom('org_keys')
      .select(['kek_id', 'wrapped_key', 'shredded_at'])
      .where('org_id', '=', org)
      .forUpdate()
      .executeTakeFirst();
    return liveKey(org, row);
  }

  return {
    orgId,

    async orgAdminOf(userId) {
      const row = await db
        .selectFrom('org_memberships')
        .select('org_id')
        .where('org_id', 'in', scopedOrg)
        .where('user_id', '=', userId)
        .where('role', 'in', ['owner', 'admin'])
        .executeTakeFirst();
      return row?.org_id ?? null;
    },

    lockKey,

    async createKey(key) {
      await db
        .insertInto('org_keys')
        .values({ org_id: await orgId(), kek_id: key.kekId, wrapped_key: key.wrappedKey })
        .onConflict((oc) => oc.column('org_id').doNothing())
        .execute();
      const stored = await lockKey();
      if (stored === null) throw new Error(`org key for workspace ${ws} vanished after insert`);
      return stored;
    },

    async rewrapKey(key) {
      await db
        .updateTable('org_keys')
        .set({ kek_id: key.kekId, wrapped_key: key.wrappedKey, rewrapped_at: sql<Date>`now()` })
        .where('org_id', 'in', scopedOrg)
        .execute();
    },

    async lock(name) {
      const locked = await db
        .selectFrom('org_connections')
        .select('name')
        .where('org_id', 'in', scopedOrg)
        .where('name', '=', name)
        .forUpdate()
        .executeTakeFirst();
      return locked === undefined ? null : get(name);
    },

    async addVersion(v) {
      const org = await orgId();
      if (v.version === 1) {
        await db
          .insertInto('org_connections')
          .values({ org_id: org, name: v.name, type: v.type, current_version: 1 })
          .execute();
      }
      const row = await db
        .insertInto('org_connection_versions')
        .values({
          org_id: org,
          name: v.name,
          version: v.version,
          type: v.type,
          config: JSON.stringify(v.config),
          allowed_origins: [...v.allowedOrigins],
          idempotency: v.idempotency,
          secrets_from: v.secrets.kind === 'own' ? v.version : v.secrets.from,
          ciphertext: v.secrets.kind === 'own' ? v.secrets.ciphertext : null,
        })
        .returning(VERSION_COLUMNS)
        .executeTakeFirstOrThrow();
      if (v.version > 1) {
        await db
          .updateTable('org_connections')
          .set({
            type: v.type,
            current_version: v.version,
            status: sql<ConnectionStatusColumn>`CASE WHEN status = 'disabled' THEN 'disabled' ELSE 'unchecked' END`,
            last_checked_at: null,
            last_error: null,
            updated_at: sql<Date>`now()`,
          })
          .where('org_id', '=', org)
          .where('name', '=', v.name)
          .execute();
      }
      return toVersion(row);
    },

    async setStatus(name, status) {
      await db
        .updateTable('org_connections')
        .set({ status, updated_at: sql<Date>`now()` })
        .where('org_id', 'in', scopedOrg)
        .where('name', '=', name)
        .execute();
    },

    async list() {
      return (await summaries().orderBy('c.name').execute()).map(toSummary);
    },

    get,

    async versions(name) {
      const rows = await db
        .selectFrom('org_connection_versions')
        .select(VERSION_COLUMNS)
        .where('org_id', 'in', scopedOrg)
        .where('name', '=', name)
        .orderBy('version', 'desc')
        .execute();
      return rows.map(toVersion);
    },

    async resolve(names) {
      if (names.length === 0) return new Map();
      const own = await db
        .selectFrom('connections')
        .select(['name', 'status', 'current_version'])
        .where('workspace_id', '=', ws)
        .where('name', 'in', [...names])
        .execute();
      const shadowed = new Set(own.map((r) => r.name));
      const out = new Map<string, ScopedVersion>();
      for (const r of own)
        if (r.status !== 'disabled')
          out.set(r.name, { scope: 'workspace', version: r.current_version });
      const rest = names.filter((n) => !shadowed.has(n));
      if (rest.length === 0) return out;
      const org = await db
        .selectFrom('org_connections')
        .select(['name', 'current_version'])
        .where('org_id', 'in', scopedOrg)
        .where('name', 'in', rest)
        .where('status', '<>', 'disabled')
        .execute();
      for (const r of org) out.set(r.name, { scope: 'org', version: r.current_version });
      return out;
    },
  };
}

/** A pinned org version as the worker reads it, with the org its credentials are bound to. */
export interface PinnedOrgConnection extends PinnedConnection {
  readonly orgId: string;
}

/**
 * The worker's read of org connections (REQ-460 part four). Only the org of the workspace the
 * transaction names is visible to `relay_worker` (migration 0216), and each read also checks that
 * `workspaceId` is that workspace, so a call for another run's workspace finds nothing.
 */
export interface OrgConnectionReader {
  /** The org key with its org; null when the org has none. Throws once it was shredded. */
  key(workspaceId: string): Promise<(WorkspaceKey & { readonly orgId: string }) | null>;
  /** One pinned version; null when the version or its sealing version isn't stored. */
  version(workspaceId: string, name: string, version: number): Promise<PinnedOrgConnection | null>;
}

export function createOrgConnectionReader(db: Kysely<Database>): OrgConnectionReader {
  // The definer function reads the workspace the worker can't; the setting must be this run's.
  const inWorkspace = (workspaceId: string) =>
    sql<boolean>`current_setting('relay.workspace_id', true) = ${workspaceId}`;
  const transactionOrg = sql<string>`relay_transaction_org_id()`;
  return {
    async key(workspaceId) {
      const row = await db
        .selectFrom('org_keys')
        .select(['org_id', 'kek_id', 'wrapped_key', 'shredded_at'])
        .where('org_id', '=', transactionOrg)
        .where(inWorkspace(workspaceId))
        .executeTakeFirst();
      if (row === undefined) return null;
      const key = liveKey(row.org_id, row);
      return key === null ? null : { ...key, orgId: row.org_id };
    },

    async version(workspaceId, name, version) {
      const row = await db
        .selectFrom('org_connection_versions as v')
        .innerJoin('org_connections as c', (j) =>
          j.onRef('c.org_id', '=', 'v.org_id').onRef('c.name', '=', 'v.name'),
        )
        .innerJoin('org_connection_versions as s', (j) =>
          j
            .onRef('s.org_id', '=', 'v.org_id')
            .onRef('s.name', '=', 'v.name')
            .onRef('s.version', '=', 'v.secrets_from'),
        )
        .select([
          'v.org_id',
          'c.status',
          'v.type',
          'v.config',
          'v.allowed_origins',
          's.version as sealed_version',
          's.ciphertext',
        ])
        .where('v.org_id', '=', transactionOrg)
        .where(inWorkspace(workspaceId))
        .where('v.name', '=', name)
        .where('v.version', '=', version)
        .executeTakeFirst();
      if (row === undefined || row.ciphertext === null) return null;
      return {
        orgId: row.org_id,
        status: row.status,
        type: row.type,
        config: row.config,
        allowedOrigins: row.allowed_origins,
        sealedVersion: row.sealed_version,
        ciphertext: row.ciphertext,
      };
    },
  };
}

/** An org key not under its target KEK, for the rewrap tool. */
export interface StaleOrgKey extends WorkspaceKey {
  readonly orgId: string;
}

/**
 * Org keys across every org, for the operator's rewrap tool (RUNBOOK "Secrets KEK rotation"). It
 * runs as the owner, never as the api's role, like WorkspaceKeyRepository.
 */
export interface OrgKeyRepository {
  /** Up to `limit` live keys not under their target, by org id after `after`, locked, skipping held rows. */
  lockStale(
    target: { readonly install: string; readonly orgs: Readonly<Record<string, string>> },
    after: string,
    limit: number,
    orgId?: string,
  ): Promise<readonly StaleOrgKey[]>;
  /** Stores the new wrap only if the row still has the old KEK id; false when it changed. */
  rewrap(key: StaleOrgKey, next: WorkspaceKey): Promise<boolean>;
  countStale(
    target: { readonly install: string; readonly orgs: Readonly<Record<string, string>> },
    orgId?: string,
  ): Promise<number>;
  /** The org's first workspace, whose trail records what happens to the org key; null if none. */
  auditWorkspace(orgId: string): Promise<string | null>;
}

export function createOrgKeyRepository(db: Kysely<Database>): OrgKeyRepository {
  const staleKeys = (
    t: { readonly install: string; readonly orgs: Readonly<Record<string, string>> },
    orgId: string | undefined,
  ) => {
    const q = db
      .selectFrom('org_keys as k')
      .where('k.shredded_at', 'is', null)
      .where(
        sql<boolean>`k.kek_id <> coalesce(${JSON.stringify(t.orgs)}::jsonb ->> k.org_id, ${t.install})`,
      );
    return orgId === undefined ? q : q.where('k.org_id', '=', orgId);
  };
  return {
    async lockStale(target, after, limit, orgId) {
      const rows = await staleKeys(target, orgId)
        .select(['k.org_id', 'k.kek_id', 'k.wrapped_key'])
        .where('k.org_id', '>', after)
        .orderBy('k.org_id')
        .limit(limit)
        .forUpdate()
        .skipLocked()
        .execute();
      return rows.map((r) => ({ orgId: r.org_id, kekId: r.kek_id, wrappedKey: r.wrapped_key }));
    },

    async rewrap(key, next) {
      const res = await db
        .updateTable('org_keys')
        .set({ kek_id: next.kekId, wrapped_key: next.wrappedKey, rewrapped_at: sql<Date>`now()` })
        .where('org_id', '=', key.orgId)
        .where('kek_id', '=', key.kekId)
        .executeTakeFirst();
      return Number(res.numUpdatedRows) === 1;
    },

    async countStale(target, orgId) {
      const row = await staleKeys(target, orgId)
        .select((eb) => eb.fn.countAll<string>().as('n'))
        .executeTakeFirstOrThrow();
      return Number(row.n);
    },

    async auditWorkspace(orgId) {
      const row = await db
        .selectFrom('workspaces')
        .select('id')
        .where('org_id', '=', orgId)
        .orderBy('created_at')
        .orderBy('id')
        .limit(1)
        .executeTakeFirst();
      return row?.id ?? null;
    },
  };
}
