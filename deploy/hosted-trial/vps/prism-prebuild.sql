-- Prism-lite migration 0027's two partial indexes on prism.requests, built CONCURRENTLY before
-- prism-migrate runs (RUNBOOK "Indexes on a large table", D-3000). Under the production profile
-- prism-migrate refuses 0027 until they exist, are valid and match it exactly (D-2678). deploy.sh
-- pipes this to psql as the owner on every up with the demo account on; once 0027 is applied it
-- does nothing, as it does while 0008 is pending: that migration's own check wants the full
-- indexes, and refuses by name until they are built (RUNBOOK).
\set ON_ERROR_STOP on
-- pg_get_indexdef qualifies names as 0027's check reads them.
SET search_path = pg_catalog;
-- Each build waits for older transactions; past this it fails into deploy.sh's message, and the
-- next run drops the invalid index it left and builds again.
SET lock_timeout = '5min';
SELECT to_regclass('prism.pgmigrations') IS NOT NULL
   AND to_regclass('prism.requests') IS NOT NULL AS prism_log \gset
\if :prism_log
SELECT NOT EXISTS (SELECT FROM prism.pgmigrations WHERE name = '0027_partial_search_indexes')
       AS prism_0027_pending,
       EXISTS (SELECT FROM prism.pgmigrations WHERE name = '0008_request_search')
       AS prism_0008_done \gset
\if :prism_0027_pending
\if :prism_0008_done
\echo 'Prebuilding Prism-lite migration 0027''s indexes; each build waits for open transactions on prism.requests.'
-- A build cut short leaves an invalid index that IF NOT EXISTS would keep; build it again.
SELECT format('DROP INDEX CONCURRENTLY %s', i.indexrelid::regclass)
  FROM pg_index i
 WHERE i.indexrelid IN (to_regclass('prism.requests_step_key_partial'),
                        to_regclass('prism.requests_trace_partial'))
   AND NOT i.indisvalid \gexec
CREATE INDEX CONCURRENTLY IF NOT EXISTS requests_step_key_partial ON prism.requests
  (idempotency_key text_pattern_ops) WHERE idempotency_key IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS requests_trace_partial ON prism.requests (trace_id)
  WHERE trace_id IS NOT NULL;
-- Then 0027 takes no lock on the log: drop the full ones once both partial ones check out as
-- 0027 wants them.
SELECT format('DROP INDEX CONCURRENTLY IF EXISTS %s', name)
  FROM unnest(ARRAY['prism.requests_step_key', 'prism.requests_trace']) AS name
 WHERE (SELECT count(*) FROM pg_index i
         WHERE i.indisvalid
           AND pg_get_indexdef(i.indexrelid) IN (
             'CREATE INDEX requests_step_key_partial ON prism.requests USING btree '
             '(idempotency_key text_pattern_ops) WHERE (idempotency_key IS NOT NULL)',
             'CREATE INDEX requests_trace_partial ON prism.requests USING btree (trace_id) '
             'WHERE (trace_id IS NOT NULL)')) = 2 \gexec
\endif
\endif
\endif
