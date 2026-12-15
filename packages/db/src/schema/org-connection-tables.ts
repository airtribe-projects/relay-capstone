import type { ColumnType } from 'kysely';
import type { ConnectionIdempotencyColumn, ConnectionStatusColumn } from './tables.js';

// The org connection tables (REQ-460 part four), apart from tables.ts so it stays under its size
// ceiling; the Database interface there names them.

type Timestamp = ColumnType<Date, Date | string, Date | string>;
type CreatedAt = ColumnType<Date, Date | string | undefined, never>;
type Defaulted<T> = ColumnType<T, T | undefined, T>;

/** An org's data key, wrapped by the KEK `kek_id` names and bound to the org (REQ-460 part four). */
export interface OrgKeysTable {
  org_id: string;
  kek_id: string;
  wrapped_key: Buffer;
  created_at: CreatedAt;
  rewrapped_at: Timestamp | null;
  /** Set once the key is destroyed with the org's workspace keys (REQ-763). Owner only. */
  shredded_at: ColumnType<Date | null, Date | undefined, Date>;
}

/** The static types an org connection may have (REQ-460 part four, D-3407). */
export type OrgConnectionTypeColumn = 'bearer' | 'api_key' | 'basic' | 'hmac';

/** An org connection's current state; its versions hold settings and credentials. */
export interface OrgConnectionsTable {
  org_id: string;
  name: string;
  type: OrgConnectionTypeColumn;
  status: Defaulted<ConnectionStatusColumn>;
  current_version: number;
  last_checked_at: Timestamp | null;
  last_error: string | null;
  created_at: CreatedAt;
  updated_at: ColumnType<Date, Date | string | undefined, Date | string>;
}

/** One version of an org connection, sealed under the org key or borrowing an earlier one's. */
export interface OrgConnectionVersionsTable {
  org_id: string;
  name: string;
  version: number;
  type: OrgConnectionTypeColumn;
  config: ColumnType<Record<string, string>, string, never>;
  allowed_origins: ColumnType<string[], string[], never>;
  secrets_from: number;
  ciphertext: ColumnType<Buffer | null, Buffer | null, never>;
  idempotency: ColumnType<
    ConnectionIdempotencyColumn,
    ConnectionIdempotencyColumn | undefined,
    never
  >;
  sealed: ColumnType<boolean, never, never>;
  borrows_sealed: ColumnType<boolean, never, never>;
  created_at: CreatedAt;
}
