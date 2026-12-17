-- Up Migration
-- Plan limits read by value, a member edit that kept someone out of the org, and support grants
-- measured in hours (D-3496).
-- A plan value spelled with a fractional zero (1000.0) is the whole number the plan schema
-- allows, but the run stamp (0154, 0170), the AI spend check (0182, 0225), the running cap
-- (0193) and the SSO members limit (0225) matched its text and dropped it or refused it. Each
-- now reads the JSON number's value: whole and in range is that number, anything else as
-- before. The running cap also gets the
-- plan schema's upper bound, 2^53 - 1, past which it is 0 like any value the schema refuses.
-- The AI spend check reads the limit again once it holds the org's hold lock, so a check that
-- waited there never weighs newer holds against an older limit.
-- A workspace-only member edited out of every workspace (0157, 0222) left the org with no
-- removal to undo; they now keep a plain org row.
-- The support grant window (0169) added 7 calendar days, which across a spring-forward is 167
-- hours, while the api grants up to 168 hours; it is now 168 hours either way.
SET lock_timeout = '5s';

-- The JSON number's value when it is whole and within lo..hi, else null; a string, an object or
-- a fraction is never cast, so no off-shape plan can raise.
CREATE FUNCTION relay_jsonb_whole(v jsonb, lo numeric, hi numeric) RETURNS numeric
  LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $$
  SELECT CASE WHEN jsonb_typeof(v) = 'number' THEN (
    SELECT n FROM (SELECT (v #>> '{}')::numeric AS n) x
     WHERE n BETWEEN lo AND hi AND n = trunc(n)) END
$$;
REVOKE ALL ON FUNCTION relay_jsonb_whole(jsonb, numeric, numeric) FROM PUBLIC;

DO $$
BEGIN
  -- As 0170, with each number read by value and stamped as the integer it is.
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION relay_runs_runtime_limits() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
    DECLARE
      l jsonb;
    BEGIN
      IF TG_OP = 'UPDATE' THEN
        IF NEW.runtime_limits IS DISTINCT FROM OLD.runtime_limits THEN
          RAISE EXCEPTION 'a run''s runtime limits are fixed when it is created'
            USING ERRCODE = 'check_violation';
        END IF;
        RETURN NEW;
      END IF;
      -- A recovery continues its source run, so it keeps the limits that run started under.
      IF NEW.recovery_of IS NOT NULL THEN
        SELECT r.runtime_limits INTO NEW.runtime_limits FROM runs r
         WHERE r.id = NEW.recovery_of AND r.workspace_id = NEW.workspace_id;
        RETURN NEW;
      END IF;
      SELECT p.limits INTO l
        FROM workspaces w JOIN org_plans p ON p.org_id = w.org_id
       WHERE w.id = NEW.workspace_id;
      NEW.runtime_limits := NULLIF(jsonb_strip_nulls(jsonb_build_object(
        'code_step_time_ms',
          to_jsonb(relay_jsonb_whole(l -> 'code_step_time_ms', 1, 60000)::integer),
        'code_step_memory_bytes',
          to_jsonb(relay_jsonb_whole(l -> 'code_step_memory_bytes', 1048576, 1073741824)::bigint),
        'agent_turns',
          to_jsonb(relay_jsonb_whole(l -> 'agent_turns', 1, 20)::integer),
        'extension_nodes',
          CASE WHEN jsonb_typeof(l -> 'extension_nodes') = 'array'
                AND jsonb_array_length(l -> 'extension_nodes') <= 64
                AND NOT EXISTS (
                  SELECT 1 FROM jsonb_array_elements(l -> 'extension_nodes') e
                   WHERE jsonb_typeof(e) <> 'string' OR NOT (e #>> '{}') ~ '^[a-z][a-z0-9_]{0,39}$')
               THEN l -> 'extension_nodes' END)), '{}'::jsonb);
      RETURN NEW;
    END;
    $body$
  $f$, current_schema());

  -- As 0225, with the limit read by value, and read again under the org's hold lock. The first
  -- read keeps an org with no limit from taking the lock at all.
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION relay_plan_ai_spend(
      p_workspace_id text, p_run_id text, p_step_seq integer, p_attempt integer)
      RETURNS TABLE (readable boolean, plan_limit bigint, spent bigint, held bigint)
      LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
    DECLARE
      v_org text;
      v_raw jsonb;
      v_limit bigint;
      v_month timestamptz := date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC';
    BEGIN
      IF p_workspace_id IS DISTINCT FROM current_setting('relay.workspace_id', true) THEN
        RAISE EXCEPTION 'relay_plan_ai_spend: %% is not the transaction''s workspace', p_workspace_id
          USING ERRCODE = '42501';
      END IF;
      -- The override wins key by key, an explicit null included, as org-plan-repository reads it.
      SELECT w.org_id,
             (p.limits || coalesce(p.limits_override, '{}'::jsonb)) -> 'ai_spend_micros_per_month'
        INTO v_org, v_raw
        FROM workspaces w LEFT JOIN org_plans p ON p.org_id = w.org_id
       WHERE w.id = p_workspace_id;
      IF v_raw IS NULL OR jsonb_typeof(v_raw) = 'null' THEN
        RETURN;
      END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended('relay.ai_plan_holds:' || v_org, 0));
      SELECT (p.limits || coalesce(p.limits_override, '{}'::jsonb)) -> 'ai_spend_micros_per_month'
        INTO v_raw
        FROM org_plans p WHERE p.org_id = v_org;
      IF v_raw IS NULL OR jsonb_typeof(v_raw) = 'null' THEN
        RETURN;
      END IF;
      v_limit := relay_jsonb_whole(v_raw, 0, 999999999999999999);
      IF v_limit IS NULL THEN
        RETURN QUERY SELECT false, NULL::bigint, NULL::bigint, NULL::bigint;
        RETURN;
      END IF;
      RETURN QUERY
        SELECT true, v_limit,
          (SELECT coalesce(sum(l.cost_micros), 0)::bigint
             FROM workspaces w JOIN ai_cost_ledger l ON l.workspace_id = w.id
            WHERE w.org_id = v_org AND l.created_at >= v_month AND l.operator_key)
          -- Calls outside runs are booked only on the operator's key (0180).
          + (SELECT coalesce(sum(o.cost_micros), 0)::bigint
               FROM workspaces w JOIN ai_operator_usage o ON o.workspace_id = w.id
              WHERE w.org_id = v_org AND o.created_at >= v_month),
          (SELECT coalesce(sum(h.hold_micros), 0)::bigint
             FROM workspaces w JOIN ai_budget_holds h ON h.workspace_id = w.id
            WHERE w.org_id = v_org AND h.plan_hold AND h.expires_at > now()
              AND NOT (h.run_id = p_run_id AND h.step_seq = p_step_seq
                       AND h.attempt = p_attempt));
    END
    $body$
  $f$, current_schema());

  -- As 0193, with the value read by value and bounded by the plan schema's 2^53 - 1.
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION relay_org_running_caps()
      RETURNS TABLE (org_id text, cap numeric)
      LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
    BEGIN
      IF current_setting('relay.workspace_id', true) IS DISTINCT FROM '*' THEN
        RAISE EXCEPTION 'relay_org_running_caps runs only across workspaces'
          USING ERRCODE = '42501';
      END IF;
      RETURN QUERY
        SELECT x.org_id, coalesce(relay_jsonb_whole(x.v, 0, 9007199254740991), 0)
          FROM (SELECT p.org_id,
                       (p.limits || coalesce(p.limits_override, '{}'::jsonb)) -> 'running_jobs' AS v
                  FROM org_plans p) x
         WHERE x.v IS NOT NULL AND jsonb_typeof(x.v) <> 'null';
    END
    $body$
  $f$, current_schema());

  -- As 0225, with the limit read by value; one that isn't whole and in range still answers full.
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION relay_org_members_full(p_org_id text) RETURNS boolean
      LANGUAGE plpgsql STABLE SET search_path = pg_catalog, %I, pg_temp
    AS $body$
    DECLARE
      v_raw jsonb;
      v_limit numeric;
    BEGIN
      SELECT (p.limits || coalesce(p.limits_override, '{}'::jsonb)) -> 'members' INTO v_raw
        FROM org_plans p WHERE p.org_id = p_org_id;
      IF v_raw IS NULL OR jsonb_typeof(v_raw) = 'null' THEN
        RETURN false;
      END IF;
      v_limit := relay_jsonb_whole(v_raw, 0, 999999999999999999);
      IF v_limit IS NULL THEN
        RETURN true;
      END IF;
      RETURN (SELECT count(*) FROM (
                SELECT user_id FROM org_memberships WHERE org_id = p_org_id
                UNION
                SELECT m.user_id FROM workspace_memberships m
                  JOIN workspaces w ON w.id = m.workspace_id
                 WHERE w.org_id = p_org_id) people) >= v_limit;
    END
    $body$
  $f$, current_schema());

  -- As 0222, and a workspace-only member left in no workspace keeps a plain org row.
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION relay_update_org_member(
      p_user text, p_org_id text, p_target text, p_org_role text, p_workspaces jsonb
    ) RETURNS text
      LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
    DECLARE
      v_caller text;
      v_target text;
      v_ws text;
      v_constraint text;
      v_org_row boolean;
    BEGIN
      IF p_target = p_user THEN
        RETURN 'protected';
      END IF;
      IF p_org_role IS NOT NULL AND p_org_role NOT IN ('admin', 'member') THEN
        RAISE EXCEPTION 'org role %% can not be granted here', p_org_role USING ERRCODE = '22023';
      END IF;
      -- First, before any row is read: every change to one person in one org queues here, a
      -- workspace-only member (no org row to lock) included, so the roles read next are current.
      PERFORM pg_advisory_xact_lock(hashtextextended('relay.org_member:' || p_org_id || ':' || p_target, 0));
      -- Then the order account deletion takes (D-2212): every workspace member lock of the org in
      -- id order, the two users rows in id order, and after the org_memberships rows, the org row.
      FOR v_ws IN SELECT id FROM workspaces WHERE org_id = p_org_id ORDER BY id LOOP
        PERFORM pg_advisory_xact_lock(hashtextextended('relay.members:' || v_ws, 0));
      END LOOP;
      PERFORM 1 FROM users WHERE id IN (p_user, p_target) ORDER BY id FOR NO KEY UPDATE;
      SELECT max(role) FILTER (WHERE user_id = p_user), max(role) FILTER (WHERE user_id = p_target)
        INTO v_caller, v_target
        FROM (SELECT user_id, role FROM org_memberships
               WHERE org_id = p_org_id AND user_id IN (p_user, p_target)
               ORDER BY user_id FOR UPDATE) locked;
      PERFORM 1 FROM organizations WHERE id = p_org_id FOR NO KEY UPDATE;
      IF v_caller IS NULL OR v_caller NOT IN ('owner', 'admin') THEN
        RETURN 'denied';
      END IF;
      v_org_row := v_target IS NOT NULL;
      IF v_target IS NULL AND EXISTS (
        SELECT 1 FROM workspace_memberships m JOIN workspaces w ON w.id = m.workspace_id
         WHERE w.org_id = p_org_id AND m.user_id = p_target)
      THEN
        v_target := 'member';
      END IF;
      IF v_target IS NULL THEN
        RETURN 'not_member';
      END IF;
      IF v_target = 'owner' THEN
        RETURN 'protected';
      END IF;
      IF p_workspaces IS NOT NULL THEN
        IF (SELECT count(*) FROM jsonb_array_elements(p_workspaces)) <>
           (SELECT count(DISTINCT e->>'workspace_id') FROM jsonb_array_elements(p_workspaces) e)
           OR EXISTS (
             SELECT 1 FROM jsonb_array_elements(p_workspaces) e
              WHERE NOT EXISTS (
                SELECT 1 FROM workspaces w
                 WHERE w.id = e->>'workspace_id' AND w.org_id = p_org_id))
        THEN
          RETURN 'invalid_workspace';
        END IF;
        BEGIN
          -- A workspace they lose takes their keys and remembered pick with it, as removal does.
          WITH dropped AS (
            DELETE FROM workspace_memberships m
             USING workspaces w
             WHERE w.id = m.workspace_id AND w.org_id = p_org_id AND m.user_id = p_target
               AND NOT EXISTS (
                 SELECT 1 FROM jsonb_array_elements(p_workspaces) e
                  WHERE e->>'workspace_id' = m.workspace_id)
            RETURNING m.workspace_id)
          UPDATE api_keys k SET revoked_at = now()
           WHERE k.workspace_id IN (SELECT workspace_id FROM dropped)
             AND k.created_by_user_id = p_target AND k.revoked_at IS NULL;
          UPDATE users SET last_workspace_id = NULL
           WHERE id = p_target
             AND last_workspace_id IN (
               SELECT w.id FROM workspaces w
                WHERE w.org_id = p_org_id
                  AND NOT EXISTS (
                    SELECT 1 FROM jsonb_array_elements(p_workspaces) e
                     WHERE e->>'workspace_id' = w.id));
          INSERT INTO workspace_memberships (workspace_id, user_id, role)
          SELECT e->>'workspace_id', p_target, e->>'role'
            FROM jsonb_array_elements(p_workspaces) e
          ON CONFLICT (workspace_id, user_id) DO UPDATE
            SET role = EXCLUDED.role, updated_at = now()
            WHERE workspace_memberships.role IS DISTINCT FROM EXCLUDED.role;
          UPDATE api_keys k SET revoked_at = now()
            FROM jsonb_array_elements(p_workspaces) e
           WHERE k.workspace_id = e->>'workspace_id'
             AND k.created_by_user_id = p_target AND k.revoked_at IS NULL
             AND jsonb_typeof(e->'revoke_key_scopes') = 'array'
             AND k.scopes && ARRAY(SELECT jsonb_array_elements_text(e->'revoke_key_scopes'));
        EXCEPTION WHEN check_violation THEN
          -- 0043's trigger raises with no constraint name: this would leave a workspace with no
          -- owner. A named CHECK failing is a real error and stays one.
          GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
          IF v_constraint <> '' THEN
            RAISE;
          END IF;
          RETURN 'last_owner';
        END;
      END IF;
      -- A workspace-only member edited out of every workspace keeps a plain org row: without one
      -- they would leave the org with no removal to undo.
      IF p_org_role IS NOT NULL OR (NOT v_org_row AND NOT EXISTS (
        SELECT 1 FROM workspace_memberships m JOIN workspaces w ON w.id = m.workspace_id
         WHERE w.org_id = p_org_id AND m.user_id = p_target))
      THEN
        INSERT INTO org_memberships (user_id, org_id, role)
        VALUES (p_target, p_org_id, coalesce(p_org_role, 'member'))
        ON CONFLICT (user_id, org_id) DO UPDATE SET role = EXCLUDED.role
          WHERE org_memberships.role <> EXCLUDED.role;
      END IF;
      RETURN 'done';
    END
    $body$
  $f$, current_schema());

END
$$;

-- Last, so support_grants' exclusive lock is held only to commit. One row per grant: the check
-- of the rows already there is short.
ALTER TABLE support_grants DROP CONSTRAINT support_grants_window,
  ADD CONSTRAINT support_grants_window
    CHECK (expires_at > created_at AND expires_at <= created_at + interval '168 hours');
