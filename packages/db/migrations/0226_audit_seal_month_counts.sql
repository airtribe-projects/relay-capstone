-- Up Migration
-- How many of a seal's rows fell in each UTC month (REQ-215b). Retention drops whole monthly
-- partitions, so a seal may be short only by its dropped months' counts: verification no longer
-- guesses from seal dates, which let a deleted kept-month row pass as retired. Seals written
-- before this column keep that date rule; the worker's table-wide INSERT already covers it.
SET lock_timeout = '5s';

ALTER TABLE audit_seals ADD COLUMN month_counts jsonb
  CHECK (month_counts IS NULL OR jsonb_typeof(month_counts) = 'object');
