import { sql, type Kysely } from 'kysely';
import type { Database } from '../schema/tables.js';
import { refreshMarginSeconds, TOKEN_LEASE_SECONDS } from './connection-token-repository.js';

export type GrantRevokedReason = 'disconnected' | 'invalid_grant' | 'expired';

/** A connection's consent as the api shows it: never a token. */
export type ConsentView =
  | { readonly status: 'none' }
  | { readonly status: 'granted'; readonly grantedAt: Date }
  | { readonly status: 'revoked'; readonly revokedAt: Date; readonly reason: GrantRevokedReason };

/** The grant as a worker reads it at step time. */
export interface WorkerGrant {
  readonly status: 'granted' | 'revoked';
  readonly clientId: string;
  readonly tokenUrl: string;
  /** The sealed access token while it is before its refresh time, else null. */
  readonly freshAccess: Buffer | null;
  readonly refresh: Buffer | null;
  readonly leaseHeld: boolean;
}

/** Who a grant's tokens were issued to: the client id and token URL a version pins. */
export interface GrantIssuer {
  readonly clientId: string;
  readonly tokenUrl: string;
}

export interface NewGrant {
  readonly name: string;
  readonly clientId: string;
  readonly tokenUrl: string;
  readonly version: number;
  readonly grantedBy: string | null;
  readonly access: Buffer;
  readonly expiresInSeconds: number;
  readonly refresh: Buffer | null;
}

/**
 * OAuth2 consents (REQ-466 part two, D-1345), one row per connection. Every method is one
 * statement, so no token call ever runs inside a transaction. The api writes consents and
 * disconnects for its workspace; workers refresh and revoke in any workspace, fenced on the
 * row's refresh lease.
 */
export interface ConnectionGrantRepository {
  consent(workspaceId: string, name: string): Promise<ConsentView>;
  /** The database's clock, which stamps a disconnect; a consent reads it before its exchange. */
  now(): Promise<Date>;
  /**
   * Stores a new consent over any earlier one, clearing its lease so a racing refresh stores
   * nothing. With `exchangeStartedAt`, a disconnect at or after it wins and nothing is stored;
   * true when the consent was stored.
   */
  grant(workspaceId: string, grant: NewGrant, exchangeStartedAt?: Date): Promise<boolean>;
  /** Drops the tokens; true when a live grant was revoked. */
  disconnect(workspaceId: string, name: string): Promise<boolean>;

  read(workspaceId: string, name: string): Promise<WorkerGrant | null>;
  /**
   * Takes the refresh lease while the grant is live, unleased and due. The refresh token the
   * lease covers when held, read in the same statement, so a token rotated since an earlier
   * read is never sent; null when not held. Only a grant issued to `issuer` is claimed, so a
   * consent that replaced the one the caller read never sends its token to the old endpoint.
   */
  claim(
    workspaceId: string,
    name: string,
    owner: string,
    issuer: GrantIssuer,
  ): Promise<{ readonly refresh: Buffer | null } | null>;
  /** Stores a refreshed access token, and a rotated refresh token when given, while `owner` holds the lease. */
  store(
    workspaceId: string,
    name: string,
    owner: string,
    access: Buffer,
    expiresInSeconds: number,
    refresh: Buffer | null,
  ): Promise<boolean>;
  /** Marks the grant revoked while `owner` holds the lease (the provider refused the refresh token). */
  revoke(
    workspaceId: string,
    name: string,
    owner: string,
    reason: GrantRevokedReason,
  ): Promise<boolean>;
  release(workspaceId: string, name: string, owner: string): Promise<void>;
  /**
   * Makes the live grant's access token due now, only while it is still `sent` and the grant has
   * a refresh token: the target refused it (REQ-466 part three). A token another worker already
   * replaced is left alone, and a grant with no refresh token is never made due early, since a
   * due grant without one is revoked. True when it changed the row.
   */
  expire(workspaceId: string, name: string, sent: Buffer): Promise<boolean>;
}

const refreshAt = (expiresIn: number) =>
  sql<Date>`now() + make_interval(secs => ${expiresIn - refreshMarginSeconds(expiresIn)})`;
const expiresAt = (expiresIn: number) => sql<Date>`now() + make_interval(secs => ${expiresIn})`;

export function createConnectionGrantRepository(db: Kysely<Database>): ConnectionGrantRepository {
  const row = (workspaceId: string, name: string) =>
    db
      .updateTable('connection_grants')
      .where('workspace_id', '=', workspaceId)
      .where('name', '=', name);

  return {
    async consent(workspaceId, name) {
      const r = await db
        .selectFrom('connection_grants')
        .select(['status', 'granted_at', 'revoked_at', 'revoked_reason'])
        .where('workspace_id', '=', workspaceId)
        .where('name', '=', name)
        .executeTakeFirst();
      if (r === undefined) return { status: 'none' };
      if (r.status === 'granted') return { status: 'granted', grantedAt: r.granted_at };
      if (r.revoked_at === null || r.revoked_reason === null) {
        throw new Error(`connection grant ${name} is revoked without a reason`);
      }
      return { status: 'revoked', revokedAt: r.revoked_at, reason: r.revoked_reason };
    },

    async now() {
      const r = await sql<{ now: Date }>`SELECT now() AS now`.execute(db);
      const at = r.rows[0]?.now;
      if (at === undefined) throw new Error('SELECT now() returned no row');
      return at;
    },

    async grant(workspaceId, g, exchangeStartedAt) {
      const values = {
        client_id: g.clientId,
        token_url: g.tokenUrl,
        granted_version: g.version,
        granted_by: g.grantedBy,
        granted_at: sql<Date>`now()`,
        status: 'granted' as const,
        revoked_reason: null,
        revoked_at: null,
        access_ciphertext: g.access,
        refresh_ciphertext: g.refresh,
        expires_at: expiresAt(g.expiresInSeconds),
        refresh_at: refreshAt(g.expiresInSeconds),
        lease_owner: null,
        lease_expires_at: null,
        updated_at: sql<Date>`now()`,
      };
      // The conflict arm sees the row as a concurrent disconnect committed it, so one that lands
      // during the exchange is never overwritten.
      const res = await db
        .insertInto('connection_grants')
        .values({ workspace_id: workspaceId, name: g.name, ...values })
        .onConflict((oc) => {
          const update = oc.columns(['workspace_id', 'name']).doUpdateSet(values);
          return exchangeStartedAt === undefined
            ? update
            : update.where((eb) =>
                eb.not(
                  eb.and([
                    eb('connection_grants.revoked_reason', '=', 'disconnected'),
                    eb('connection_grants.revoked_at', '>=', exchangeStartedAt),
                  ]),
                ),
              );
        })
        .executeTakeFirst();
      return res.numInsertedOrUpdatedRows === 1n;
    },

    async disconnect(workspaceId, name) {
      const res = await row(workspaceId, name)
        .set({
          status: 'revoked',
          revoked_reason: 'disconnected',
          // Statement time, so a disconnect that commits after a callback read the clock still wins.
          revoked_at: sql<Date>`clock_timestamp()`,
          access_ciphertext: null,
          refresh_ciphertext: null,
          expires_at: null,
          refresh_at: null,
          lease_owner: null,
          lease_expires_at: null,
          updated_at: sql<Date>`now()`,
        })
        .where('status', '=', 'granted')
        .executeTakeFirst();
      return res.numUpdatedRows === 1n;
    },

    async read(workspaceId, name) {
      const r = await db
        .selectFrom('connection_grants')
        .select([
          'status',
          'client_id',
          'token_url',
          'refresh_ciphertext',
          sql<Buffer | null>`CASE WHEN refresh_at > now() THEN access_ciphertext END`.as('fresh'),
          sql<boolean>`coalesce(lease_expires_at > now(), false)`.as('lease_held'),
        ])
        .where('workspace_id', '=', workspaceId)
        .where('name', '=', name)
        .executeTakeFirst();
      return r === undefined
        ? null
        : {
            status: r.status,
            clientId: r.client_id,
            tokenUrl: r.token_url,
            freshAccess: r.fresh,
            refresh: r.refresh_ciphertext,
            leaseHeld: r.lease_held,
          };
    },

    async claim(workspaceId, name, owner, issuer) {
      // One statement, so two claimants queue on the row lock and the second sees the lease.
      const res = await row(workspaceId, name)
        .set({
          lease_owner: owner,
          lease_expires_at: sql<Date>`now() + make_interval(secs => ${TOKEN_LEASE_SECONDS})`,
        })
        .where('status', '=', 'granted')
        .where('client_id', '=', issuer.clientId)
        .where('token_url', '=', issuer.tokenUrl)
        .where((eb) =>
          eb.or([
            eb('lease_expires_at', 'is', null),
            eb('lease_expires_at', '<=', sql<Date>`now()`),
          ]),
        )
        .where((eb) =>
          eb.or([eb('refresh_at', 'is', null), eb('refresh_at', '<=', sql<Date>`now()`)]),
        )
        .returning('refresh_ciphertext')
        .executeTakeFirst();
      return res === undefined ? null : { refresh: res.refresh_ciphertext };
    },

    async store(workspaceId, name, owner, access, expiresInSeconds, refresh) {
      const res = await row(workspaceId, name)
        .set({
          access_ciphertext: access,
          expires_at: expiresAt(expiresInSeconds),
          refresh_at: refreshAt(expiresInSeconds),
          // A provider that doesn't rotate keeps the refresh token it gave at consent.
          ...(refresh === null ? {} : { refresh_ciphertext: refresh }),
          lease_owner: null,
          lease_expires_at: null,
          updated_at: sql<Date>`now()`,
        })
        .where('lease_owner', '=', owner)
        .where('status', '=', 'granted')
        .executeTakeFirst();
      return res.numUpdatedRows === 1n;
    },

    async revoke(workspaceId, name, owner, reason) {
      const res = await row(workspaceId, name)
        .set({
          status: 'revoked',
          revoked_reason: reason,
          revoked_at: sql<Date>`now()`,
          access_ciphertext: null,
          refresh_ciphertext: null,
          expires_at: null,
          refresh_at: null,
          lease_owner: null,
          lease_expires_at: null,
          updated_at: sql<Date>`now()`,
        })
        .where('lease_owner', '=', owner)
        .where('status', '=', 'granted')
        .executeTakeFirst();
      return res.numUpdatedRows === 1n;
    },

    async release(workspaceId, name, owner) {
      await row(workspaceId, name)
        .set({ lease_owner: null, lease_expires_at: null, updated_at: sql<Date>`now()` })
        .where('lease_owner', '=', owner)
        .execute();
    },

    async expire(workspaceId, name, sent) {
      const res = await row(workspaceId, name)
        .set({ refresh_at: sql<Date>`now()`, updated_at: sql<Date>`now()` })
        .where('status', '=', 'granted')
        .where('access_ciphertext', '=', sent)
        .where('refresh_ciphertext', 'is not', null)
        .where('refresh_at', '>', sql<Date>`now()`)
        .executeTakeFirst();
      return res.numUpdatedRows === 1n;
    },
  };
}
