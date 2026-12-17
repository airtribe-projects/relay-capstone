-- Up Migration
-- REQ-714. 0178 skipped the knowledge tables where they didn't exist yet, so a server that got
-- pgvector later and replayed 0105 by hand (RUNBOOK, Knowledge bases) kept only 0105's open
-- worker read. This adds 0178's restrictive worker policy to each of them that lacks it. It
-- changes nothing where the policy is there, so the RUNBOOK replays it after 0105.
SET lock_timeout = '5s';

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['knowledge_bases', 'kb_documents', 'kb_chunks'] LOOP
    CONTINUE WHEN to_regclass(t) IS NULL;
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM pg_policy
       WHERE polrelid = to_regclass(t) AND polname = t || '_worker_workspace');
    EXECUTE format(
      $f$CREATE POLICY %I ON %I AS RESTRICTIVE FOR ALL TO relay_worker
           USING (workspace_id = current_setting('relay.workspace_id', true)
                  OR current_setting('relay.workspace_id', true) = '*')
           WITH CHECK (workspace_id = current_setting('relay.workspace_id', true)
                       OR current_setting('relay.workspace_id', true) = '*')$f$,
      t || '_worker_workspace', t);
  END LOOP;
END
$$;
