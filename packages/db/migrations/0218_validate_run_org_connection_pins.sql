-- Up Migration
-- Validate after 0217 commits, so the scan of runs takes SHARE UPDATE EXCLUSIVE, which lets reads
-- and writes go on, instead of ACCESS EXCLUSIVE. Every existing row holds the default.
SET lock_timeout = '5s';

ALTER TABLE runs VALIDATE CONSTRAINT runs_org_connection_pins_object;
