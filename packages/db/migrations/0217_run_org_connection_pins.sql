-- Up Migration
-- The org connection versions a run uses (REQ-460 part four, D-3409): name to version, pinned by
-- the trigger beside connection_pins, which keeps the names a workspace connection serves. A name
-- is in one map or the other, so the map says the scope. Names and numbers only. A constant
-- default adds the column without rewriting runs, and the check is added NOT VALID so nothing
-- scans runs under the ACCESS EXCLUSIVE lock; 0218 validates it under a weaker lock.
SET lock_timeout = '5s';

ALTER TABLE runs ADD COLUMN org_connection_pins jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE runs
  ADD CONSTRAINT runs_org_connection_pins_object
    CHECK (jsonb_typeof(org_connection_pins) = 'object') NOT VALID;
