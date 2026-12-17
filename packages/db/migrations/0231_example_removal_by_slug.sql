-- Up Migration
-- REQ-346. In multi mode the server picks a workflow's id (wf_...) and the loader's example_ name
-- becomes the slug, so the id-prefix check made every loaded example 'not_example' and removal did
-- nothing. The check now reads the slug, which equals the id in single mode. A tenant's secret
-- bindings (0116, which cascade with the workflow) now also count as configuration, since multi
-- mode is where they exist. The rest is the 0114 definition as shipped. CREATE OR REPLACE keeps
-- the grants.
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  -- Returns what happened: removed, or the reason it kept the workflow. The workspace comes from
  -- the transaction's relay.workspace_id, never from an argument, since a definer function skips
  -- the row-level policies that would otherwise hold the caller to it. Only workflows the loader
  -- names (slug example_...) qualify, so a stray tag on another draft can't make it removable.
  -- The FOR UPDATE on the workflow row waits for any transaction still inserting a run, version
  -- or builder draft for it (each holds the row's KEY SHARE lock through its foreign key), and for
  -- any edit or publish, so the checks below see what committed. No job, approval or run row is
  -- locked, so the D-067 order is untouched. Settings someone attached (grants, approval and retry
  -- policies, a Git link, schedules, comments, reviews, webhook endpoints, budgets, secret
  -- bindings) keep the workflow as configured; layout, samples, captures and presence go with it.
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION relay_remove_example(p_workflow text)
      RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
      SET lock_timeout = '5s'
    AS $body$
    DECLARE
      ws text := nullif(current_setting('relay.workspace_id', true), '');
      wf record;
      loaded bytea;
    BEGIN
      IF ws IS NULL THEN
        RAISE EXCEPTION 'relay_remove_example needs relay.workspace_id set'
          USING ERRCODE = 'insufficient_privilege';
      END IF;
      SELECT w.status, w.definition, w.slug INTO wf
        FROM workflows w
       WHERE w.id = p_workflow AND w.workspace_id = ws
         FOR UPDATE;
      IF NOT FOUND THEN
        RETURN 'not_found';
      END IF;
      SELECT e.loaded_sha256 INTO loaded
        FROM workflow_examples e
       WHERE e.workspace_id = ws AND e.workflow_id = p_workflow;
      IF NOT FOUND OR left(wf.slug, 8) <> 'example_' THEN
        RETURN 'not_example';
      END IF;
      IF wf.status <> 'draft'
         OR EXISTS (SELECT 1 FROM workflow_versions v
                     WHERE v.workflow_id = p_workflow AND v.workspace_id = ws) THEN
        RETURN 'published';
      END IF;
      IF EXISTS (SELECT 1 FROM runs r WHERE r.workflow_id = p_workflow AND r.workspace_id = ws) THEN
        RETURN 'has_runs';
      END IF;
      IF sha256(convert_to(wf.definition::text, 'UTF8')) <> loaded
         OR EXISTS (SELECT 1 FROM workflow_builder_drafts d
                     WHERE d.workflow_id = p_workflow AND d.workspace_id = ws) THEN
        RETURN 'edited';
      END IF;
      IF EXISTS (SELECT 1 FROM workflow_grants x WHERE x.workflow_id = p_workflow AND x.workspace_id = ws)
         OR EXISTS (SELECT 1 FROM approval_policies x WHERE x.workflow_id = p_workflow AND x.workspace_id = ws)
         OR EXISTS (SELECT 1 FROM retry_policies x WHERE x.workflow_id = p_workflow AND x.workspace_id = ws)
         OR EXISTS (SELECT 1 FROM workflow_git_sources x WHERE x.workflow_id = p_workflow AND x.workspace_id = ws)
         OR EXISTS (SELECT 1 FROM schedules x WHERE x.workflow_id = p_workflow AND x.workspace_id = ws)
         OR EXISTS (SELECT 1 FROM workflow_comments x WHERE x.workflow_id = p_workflow AND x.workspace_id = ws)
         OR EXISTS (SELECT 1 FROM workflow_reviews x WHERE x.workflow_id = p_workflow AND x.workspace_id = ws)
         OR EXISTS (SELECT 1 FROM webhook_endpoints x WHERE x.workflow_id = p_workflow AND x.workspace_id = ws)
         OR EXISTS (SELECT 1 FROM ai_budgets x WHERE x.workflow_id = p_workflow AND x.workspace_id = ws)
         OR EXISTS (SELECT 1 FROM workflow_secret_bindings x WHERE x.workflow_id = p_workflow AND x.workspace_id = ws) THEN
        RETURN 'configured';
      END IF;
      DELETE FROM workflows w WHERE w.id = p_workflow AND w.workspace_id = ws;
      RETURN 'removed';
    END
    $body$
  $f$, current_schema());
END
$$;
