import {
  resolveSetting,
  RUNTIME_SETTINGS,
  type RuntimeSettingKey,
  type SettingLevel,
} from '@relay/contract';

/** The stored rows the check reads, at each level (REQ-450); the settings service's own rows fit. */
type StoredRows = Readonly<
  Record<
    SettingLevel,
    readonly { readonly key: string; readonly value: unknown; readonly version: number }[]
  >
>;

/**
 * True when a setting PUT would leave the setting as it is (D-3256), so it stores no row and
 * records no audit entry: its level's value sent back, a clear of a level with nothing set, or,
 * for a workspace with nothing set, the value it inherits anyway (which would only pin it). Only
 * at the version the caller saw, so a stale one still gets its 409. A stored value the bounds now
 * refuse counts as set, so it can still be repaired. An org value is never a mere pin: where
 * workspaces can't override, it binds them. Env overrides don't count, as a stored value waits
 * underneath them.
 */
export function leavesSettingAsIs(
  c: {
    readonly level: SettingLevel;
    readonly key: RuntimeSettingKey;
    readonly version: number;
    readonly after: number | null;
  },
  rows: StoredRows,
): boolean {
  const def = RUNTIME_SETTINGS[c.key];
  const own = rows[c.level].find((row) => row.key === c.key);
  if ((own?.version ?? 0) !== c.version) return false;
  const set = own !== undefined && own.value !== null;
  const now = def.schema.safeParse(own?.value).data;
  if (set && now === undefined) return false;
  if (c.after === null) return !set;
  if (set) return now === c.after;
  if (c.level !== 'workspace') return false;
  const org = def.schema.safeParse(rows.org.find((row) => row.key === c.key)?.value).data;
  return c.after === resolveSetting(def, org === undefined ? {} : { org }).value;
}
