-- Up Migration
-- D-3495: three fixes to behaviour earlier migrations shipped, one section each. The trigger
-- swap goes last: DROP TRIGGER locks projects ACCESS EXCLUSIVE until commit, so it must not
-- be held across the run_events index build.
SET LOCAL lock_timeout = '5s';

-- REQ-235. The request read (relay_run_events_workspace_after) pages one workspace's events by
-- (xact_id, id); run_events_position can't narrow to the workspace, so a quiet workspace's replay
-- walked every other workspace's events to fill a page. run_events_position stays for the relay.
-- On a large table, prebuild this exact index with CREATE INDEX CONCURRENTLY outside the
-- transactional migration runner (RUNBOOK "Indexes on a large table"); IF NOT EXISTS then skips it.
CREATE INDEX IF NOT EXISTS run_events_workspace_position
  ON run_events (workspace_id, xact_id, id);
-- A failed concurrent prebuild leaves an invalid index under this name, which IF NOT EXISTS
-- would skip: refuse to finish until it is valid and the expected shape.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_index i
    WHERE i.indexrelid = to_regclass('run_events_workspace_position')
      AND i.indrelid = to_regclass('run_events')
      AND i.indisvalid
      AND NOT i.indisunique
      AND pg_get_indexdef(i.indexrelid) LIKE '%ON %run_events USING btree (workspace_id, xact_id, id)'
  ) THEN
    RAISE EXCEPTION 'run_events_workspace_position is missing, invalid or not the expected definition; drop it and rebuild it (RUNBOOK "Indexes on a large table")';
  END IF;
END
$$;

-- REQ-481. The check-first recovery's lookup pattern takes every space JavaScript's \s does, as
-- the plan and the template resolver do, so a template padded with a no-break space copies
-- instead of failing at confirmation. Only lookup_ref and space_chars differ from 0084.
DO $migration$
BEGIN
  EXECUTE format($ddl$
    CREATE OR REPLACE FUNCTION relay_copy_recovery_prefix(p_source text, p_child text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    -- The lookup pattern below spells its backslashes literally.
    SET standard_conforming_strings = on
    AS $copy$
    DECLARE
      ws text := nullif(current_setting('relay.workspace_id', true), '');
      boundary integer;
      failed_seq integer;
      copied integer;
      source_cursor text;
      snapshot jsonb;
      child_cursor text;
      continuation jsonb;
      lookup_id text;
      check_id text;
      lookup_ref text;
      space_chars constant text := '\s\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
    BEGIN
      SELECT link.boundary_seq, src.steps_executed, src.current_node_id, src.definition_snapshot,
          child.current_node_id, child.recovery_continuation
        INTO boundary, failed_seq, source_cursor, snapshot, child_cursor, continuation
      FROM run_recoveries link
      JOIN runs src ON src.id = link.source_run_id AND src.workspace_id = ws
      JOIN runs child ON child.id = link.child_run_id AND child.workspace_id = ws
      WHERE link.workspace_id = ws AND link.source_run_id = p_source AND link.child_run_id = p_child
        AND child.workflow_id = src.workflow_id AND child.recovery_of = src.id
        AND child.definition_snapshot = src.definition_snapshot
        AND src.status = 'failed'
        AND src.steps_executed IN (link.boundary_seq, link.boundary_seq + 2)
        AND child.status = 'queued' AND child.steps_executed = link.boundary_seq - 1
        AND NOT EXISTS (SELECT FROM jobs WHERE run_id = p_child)
        AND NOT EXISTS (SELECT FROM steps WHERE run_id = p_child);

      -- The failed step closes the source. Restarting at it needs proof that it sent nothing;
      -- restarting at its lookup doesn't, because the child asks the target again first.
      IF boundary IS NULL OR NOT EXISTS (
        SELECT FROM steps WHERE run_id = p_source AND workspace_id = ws
          AND step_seq = failed_seq AND node_id = source_cursor
          AND status = 'failed' AND finished_at IS NOT NULL
          AND (failed_seq <> boundary OR idempotency_key IS NULL OR dispatch_state = 'no_effect')
      ) OR EXISTS (
        SELECT FROM steps WHERE run_id = p_source AND workspace_id = ws
          AND (step_seq > failed_seq OR (step_seq < failed_seq AND
            (status <> 'succeeded' OR finished_at IS NULL)))
      ) THEN
        RAISE EXCEPTION 'invalid recovery prefix or destination';
      END IF;

      IF failed_seq = boundary + 2 THEN
        SELECT lookup.node_id, chk.node_id INTO lookup_id, check_id
        FROM steps lookup
        JOIN steps chk ON chk.run_id = lookup.run_id AND chk.workspace_id = lookup.workspace_id
          AND chk.step_seq = boundary + 1 AND chk.node_type = 'condition'
        WHERE lookup.run_id = p_source AND lookup.workspace_id = ws
          AND lookup.step_seq = boundary AND lookup.node_type = 'http_request';

        -- Template paths name an id with any character but space, dot, brace or bracket.
        -- Spaces are JavaScript's \s, as the plan reads them; \s alone is ASCII under libc or C.
        lookup_ref := '\{\{[' || space_chars || ']*nodes\.'
          || regexp_replace(lookup_id, '([\^$*+?()|\\-])', '\\\1', 'g') || '\.output[.}' || space_chars || ']';

        -- In the frozen graph the lookup is a GET leading to the condition. The condition reads
        -- the lookup's output in a template and sends on exactly one branch. The child starts at
        -- the lookup, directly or after the re-asked gate, so it asks before it sends.
        IF lookup_id IS NULL OR NOT EXISTS (
          SELECT FROM jsonb_array_elements(snapshot -> 'nodes') n
          WHERE n ->> 'id' = lookup_id AND n ->> 'type' = 'http_request'
            AND n -> 'params' ->> 'method' = 'GET' AND n ->> 'next' = check_id
        ) OR NOT EXISTS (
          SELECT FROM jsonb_array_elements(snapshot -> 'nodes') n
          WHERE n ->> 'id' = check_id AND n ->> 'type' = 'condition' AND n ->> 'next' IS NULL
            AND (coalesce(n ->> 'on_true', '') = source_cursor)
              <> (coalesce(n ->> 'on_false', '') = source_cursor)
            AND (coalesce(n -> 'params' ->> 'left', '') ~ lookup_ref
              OR coalesce(n -> 'params' ->> 'right', '') ~ lookup_ref)
        -- coalesce: a NULL here would make the whole test NULL, and IF treats that as false.
        ) OR NOT coalesce(
          (continuation IS NULL AND child_cursor = lookup_id)
          OR (continuation ->> 'targetNodeId' = lookup_id
            AND continuation ->> 'gateStepSeq' = boundary::text
            AND continuation ->> 'gateNodeId' = child_cursor
            -- The worker follows a continuation only when an approval resumes.
            AND EXISTS (
              SELECT FROM jsonb_array_elements(snapshot -> 'nodes') g
              WHERE g ->> 'id' = child_cursor AND g ->> 'type' = 'approval'
            )),
          false
        ) THEN
          RAISE EXCEPTION 'invalid recovery prefix or destination';
        END IF;
      END IF;

      INSERT INTO steps (workspace_id, run_id, step_seq, node_id, node_type, status, attempt,
        output, started_at, finished_at, duration_ms, carried_from_run_id, carried_from_step_seq,
        approval_message, carried_send)
      SELECT ws, p_child, s.step_seq, s.node_id, s.node_type, s.status, s.attempt,
        s.output, s.started_at, s.finished_at, s.duration_ms,
        coalesce(s.carried_from_run_id, s.run_id), coalesce(s.carried_from_step_seq, s.step_seq),
        coalesce(s.approval_message, a.message), s.carried_send OR s.idempotency_key IS NOT NULL
      FROM steps s
      LEFT JOIN approvals a ON a.workspace_id = ws AND a.run_id = p_source
        AND a.step_seq = s.step_seq AND a.node_id = s.node_id AND a.status = 'approved'
      WHERE s.workspace_id = ws AND s.run_id = p_source AND s.step_seq < boundary;

      GET DIAGNOSTICS copied = ROW_COUNT;
      IF copied <> boundary - 1 THEN
        RAISE EXCEPTION 'recovery prefix is not contiguous';
      END IF;
    END;
    $copy$
  $ddl$, current_schema());
END;
$migration$;

REVOKE ALL ON FUNCTION relay_copy_recovery_prefix(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION relay_copy_recovery_prefix(text, text) TO relay_api;

-- REQ-451. The project tree guard runs AFTER each row: a BEFORE row trigger can't see its
-- own row or the rows later in the same statement, so one INSERT naming two projects as each
-- other's parent stored a loop. AFTER, the walks see every row the statement wrote. The function
-- is unchanged; its RETURN NEW is ignored there.
DROP TRIGGER project_parent_guard ON projects;
CREATE TRIGGER project_parent_guard AFTER INSERT OR UPDATE OF parent_id ON projects
  FOR EACH ROW EXECUTE FUNCTION relay_project_parent_guard();
