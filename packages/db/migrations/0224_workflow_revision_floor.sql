-- Up Migration
-- Builder drafts and saved test cases restarted at revision 1 when deleted and made again, so an
-- If-Match or revision read before the delete matched the new row (#1613, D-3453). This keeps the
-- highest revision a deleted draft or case of the workflow reached; a new one starts above it.
-- The api role already updates workflows. ADD COLUMN with a constant default doesn't rewrite the
-- table, and there is no CHECK, so this file holds ACCESS EXCLUSIVE only for a catalog change.
SET lock_timeout = '5s';

ALTER TABLE workflows ADD COLUMN revision_floor bigint NOT NULL DEFAULT 0;
