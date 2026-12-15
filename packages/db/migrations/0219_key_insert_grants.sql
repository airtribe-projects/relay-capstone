-- Up Migration
-- The api makes a live key, never a shredded one. A table-wide INSERT let it write a tombstone
-- (empty wrap and a shred time pass the live-or-shredded check) as an org's or workspace's first
-- key, and every later write there would answer 503 with no way back. Its INSERT narrows to the
-- columns of a live key, as 0176 narrowed its UPDATE; the owner still writes tombstones.
SET lock_timeout = '5s';

REVOKE INSERT ON workspace_keys, org_keys FROM relay_api;
GRANT INSERT (workspace_id, kek_id, wrapped_key) ON workspace_keys TO relay_api;
GRANT INSERT (org_id, kek_id, wrapped_key) ON org_keys TO relay_api;
