-- Up Migration
-- D-3455. Plan limits and billing state that could drift from what the plan allows.
-- SSO sign-in (0172) added people to an org past its plan's members limit: the join and the
-- create now answer 'plan_full' when the person would be one more than the limit allows, checked
-- under the same workspace member lock the join already holds.
-- The worker's AI spend check (0182) read the base plan alone, so an operator's override never
-- capped a step, and it summed run-step spend alone, so operator-key calls outside runs
-- (ai_operator_usage, 0180) that the usage page shows never counted against the limit.
-- The plan gate's run count (0165, 0179) took a missing daily counter as zero runs, and the
-- usage page (0192) switched every closed day to counters once any counter of the month existed,
-- so after a rollup outage longer than its lookback the uncounted days dropped out of both. Now
-- each day before the live window counts its counter only once the rollup closed it; a day it
-- never closed counts its stored rows live, and never less than a partial counter it left. The
-- rollup closes a day for all orgs at once, so on a closed day an org with no row reads zero.
-- A payment's grace (0138) started when the past_due event reached the api, so a late delivery
-- pushed read-only back by the delay; it now starts at the event's own time (REQ-773).
-- A meter event Stripe took but Relay never recorded (0139) was resent for up to 30 days, past
-- Stripe's 24-hour dedupe window, where it bills again. Each send is now recorded as attempted
-- first; a counter whose first attempt is 23 hours old is no longer pending and waits for an
-- operator to reconcile it with Stripe (REQ-772), unless Stripe refused that first send outright.
-- A second Checkout session for an org expires the one opened before it (REQ-771).
SET lock_timeout = '5s';

CREATE TABLE stripe_meter_attempts (
  org_id            text NOT NULL REFERENCES organizations (id),
  day               date NOT NULL,
  meter             text NOT NULL CHECK (meter IN ('runs', 'steps', 'ai_spend_micros')),
  first_attempt_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, day, meter)
);

-- No grant, as stripe_meter_reports: only the functions below touch it.
ALTER TABLE stripe_meter_attempts ENABLE ROW LEVEL SECURITY;
CREATE POLICY stripe_meter_attempts_api_org ON stripe_meter_attempts AS RESTRICTIVE FOR ALL
  TO relay_api
  USING (org_id IN (SELECT org_id FROM workspaces WHERE id = current_setting('relay.workspace_id', true)))
  WITH CHECK (org_id IN (SELECT org_id FROM workspaces WHERE id = current_setting('relay.workspace_id', true)));

-- The plan gate and usage page ask whether the rollup closed a day, for any org. On a large
-- table build it first with CREATE INDEX CONCURRENTLY (RUNBOOK "Indexes on a large table").
CREATE INDEX IF NOT EXISTS org_usage_daily_closed_day_idx ON org_usage_daily (day) WHERE closed;

-- The Checkout session last opened for the org, so opening another expires it first: two open
-- sessions could both be paid, into two subscriptions. Read as org_billing is (0138); written
-- only by relay_checkout_opened and relay_checkout_put_back. After the index build: the ADD COLUMN holds org_billing's
-- exclusive lock until commit, and every trigger admission reads org_billing for read-only.
ALTER TABLE org_billing ADD COLUMN checkout_session_id text
  CHECK (checkout_session_id ~ '^cs_[A-Za-z0-9_]{1,250}$');

DO $$
BEGIN
  -- Whether one more person would pass the org's members limit, read as the plan gate reads it:
  -- the operator's override wins key by key, an explicit null lifts the limit, no plan row is no
  -- limit. A stored limit that isn't a whole number answers full, never unlimited. People count
  -- as relay_plan_usage('members') counts them. Called only from the owner's functions below.
  EXECUTE format($f$
    CREATE FUNCTION relay_org_members_full(p_org_id text) RETURNS boolean
      LANGUAGE plpgsql STABLE SET search_path = pg_catalog, %I, pg_temp
    AS $body$
    DECLARE
      v_raw jsonb;
    BEGIN
      SELECT (p.limits || coalesce(p.limits_override, '{}'::jsonb)) -> 'members' INTO v_raw
        FROM org_plans p WHERE p.org_id = p_org_id;
      IF v_raw IS NULL OR jsonb_typeof(v_raw) = 'null' THEN
        RETURN false;
      END IF;
      IF jsonb_typeof(v_raw) <> 'number' OR NOT (v_raw #>> '{}') ~ '^[0-9]{1,18}$' THEN
        RETURN true;
      END IF;
      RETURN (SELECT count(*) FROM (
                SELECT user_id FROM org_memberships WHERE org_id = p_org_id
                UNION
                SELECT m.user_id FROM workspace_memberships m
                  JOIN workspaces w ON w.id = m.workspace_id
                 WHERE w.org_id = p_org_id) people) >= (v_raw #>> '{}')::bigint;
    END
    $body$
  $f$, current_schema());

  -- As 0172, plus the members limit for someone the org doesn't count yet.
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION relay_sso_join(p_user text, p_org_id text, p_domain text) RETURNS text
      LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
    DECLARE
      v_ws text := relay_sso_workspace(p_org_id);
      v_org_role text;
      v_role text;
    BEGIN
      IF v_ws IS NULL THEN
        RETURN 'no_workspace';
      END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended('relay.members:' || v_ws, 0));
      PERFORM 1 FROM users WHERE id = p_user FOR NO KEY UPDATE;
      SELECT role INTO v_org_role FROM org_memberships
       WHERE user_id = p_user AND org_id = p_org_id FOR SHARE;
      v_role := relay_sso_join_role_locked(p_org_id, p_domain);
      IF v_role IS NULL THEN
        RETURN 'not_configured';
      END IF;
      IF v_org_role IN ('owner', 'admin') OR EXISTS (
        SELECT 1 FROM workspace_memberships m
          JOIN workspaces w ON w.id = m.workspace_id AND w.org_id = p_org_id
         WHERE m.user_id = p_user AND m.role IN ('owner', 'admin')
      ) THEN
        RETURN 'manager';
      END IF;
      IF v_org_role IS NOT NULL THEN
        RETURN 'member';
      END IF;
      IF NOT relay_sso_workspace_locked(v_ws) THEN
        RETURN 'no_workspace';
      END IF;
      -- Someone reached through a workspace role already counts, so taking the org role adds
      -- nobody to the limit.
      IF NOT EXISTS (SELECT 1 FROM workspace_memberships m
                       JOIN workspaces w ON w.id = m.workspace_id AND w.org_id = p_org_id
                      WHERE m.user_id = p_user)
         AND relay_org_members_full(p_org_id) THEN
        RETURN 'plan_full';
      END IF;
      INSERT INTO org_memberships (user_id, org_id, role) VALUES (p_user, p_org_id, 'member');
      INSERT INTO workspace_memberships (workspace_id, user_id, role)
      VALUES (v_ws, p_user, v_role)
      ON CONFLICT DO NOTHING;
      UPDATE users SET last_workspace_id = v_ws WHERE id = p_user;
      RETURN 'joined';
    END
    $body$
  $f$, current_schema());

  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION relay_sso_create_user(
      p_user text, p_email text, p_name text, p_org_id text, p_domain text
    ) RETURNS text
      LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
    DECLARE
      v_ws text := relay_sso_workspace(p_org_id);
      v_role text;
    BEGIN
      IF split_part(lower(p_email), '@', 2) IS DISTINCT FROM lower(p_domain) THEN
        RETURN 'not_configured';
      END IF;
      IF v_ws IS NULL THEN
        RETURN 'no_workspace';
      END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended('relay.members:' || v_ws, 0));
      v_role := relay_sso_join_role_locked(p_org_id, p_domain);
      IF v_role IS NULL THEN
        RETURN 'not_configured';
      END IF;
      IF NOT relay_sso_workspace_locked(v_ws) THEN
        RETURN 'no_workspace';
      END IF;
      IF relay_org_members_full(p_org_id) THEN
        RETURN 'plan_full';
      END IF;
      INSERT INTO users (id, email, display_name, last_workspace_id)
      VALUES (p_user, p_email, p_name, v_ws)
      ON CONFLICT ((lower(email))) DO NOTHING;
      IF NOT FOUND THEN
        RETURN 'email_taken';
      END IF;
      INSERT INTO org_memberships (user_id, org_id, role) VALUES (p_user, p_org_id, 'member');
      INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES (v_ws, p_user, v_role);
      RETURN 'created';
    END
    $body$
  $f$, current_schema());

  -- As 0182, with the effective limit and off-run operator spend.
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
      IF jsonb_typeof(v_raw) <> 'number' OR NOT (v_raw #>> '{}') ~ '^[0-9]{1,18}$' THEN
        RETURN QUERY SELECT false, NULL::bigint, NULL::bigint, NULL::bigint;
        RETURN;
      END IF;
      v_limit := (v_raw #>> '{}')::bigint;
      PERFORM pg_advisory_xact_lock(hashtextextended('relay.ai_plan_holds:' || v_org, 0));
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

  -- As 0179, with runs counted day by day before the live window.
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION relay_plan_usage(p_metric text, p_counters boolean DEFAULT false)
      RETURNS bigint
      LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
    DECLARE
      v_org text;
      v_month date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
      v_live date := CASE WHEN p_counters
                       THEN greatest(v_month, (now() AT TIME ZONE 'UTC')::date - 1)
                       ELSE v_month END;
    BEGIN
      SELECT org_id INTO v_org FROM workspaces
       WHERE id = current_setting('relay.workspace_id', true);
      IF v_org IS NULL THEN
        RAISE EXCEPTION 'relay_plan_usage needs relay.workspace_id' USING ERRCODE = '42501';
      END IF;
      IF p_metric = 'runs' THEN
        -- Only a day the rollup never closed pays for a live count, one day of runs by workflow
        -- index. The rollup closes a day for every org at once and writes rows only for orgs
        -- with use, so on a closed day an org without a row ran nothing.
        RETURN (SELECT coalesce(sum(CASE WHEN u.closed OR EXISTS (
                    SELECT 1 FROM org_usage_daily c WHERE c.day = g.day AND c.closed)
                  THEN coalesce(u.value, 0)
                  ELSE greatest(coalesce(u.value, 0), (
                    SELECT count(*) FROM workflows f
                      JOIN workspaces w ON w.id = f.workspace_id
                      JOIN runs r ON r.workflow_id = f.id
                     WHERE w.org_id = v_org
                       AND r.created_at >= g.day::timestamp AT TIME ZONE 'UTC'
                       AND r.created_at < (g.day + 1)::timestamp AT TIME ZONE 'UTC'))
                  END), 0)
                  FROM generate_series(v_month, v_live - 1, interval '1 day') g0
                  CROSS JOIN LATERAL (SELECT g0::date AS day) g
                  LEFT JOIN org_usage_daily u
                    ON u.org_id = v_org AND u.meter = 'runs' AND u.day = g.day)
             + (SELECT count(*) FROM workflows f
                  JOIN workspaces w ON w.id = f.workspace_id
                  JOIN runs r ON r.workflow_id = f.id
                 WHERE w.org_id = v_org
                   AND r.created_at >= v_live::timestamp AT TIME ZONE 'UTC');
      ELSIF p_metric = 'workflows' THEN
        RETURN (SELECT count(*) FROM workflows f JOIN workspaces w ON w.id = f.workspace_id
                 WHERE w.org_id = v_org);
      ELSIF p_metric = 'members' THEN
        RETURN (SELECT count(*) FROM (
                  SELECT user_id FROM org_memberships WHERE org_id = v_org
                  UNION
                  SELECT m.user_id FROM workspace_memberships m
                    JOIN workspaces w ON w.id = m.workspace_id
                   WHERE w.org_id = v_org) people);
      ELSIF p_metric = 'workspaces' THEN
        RETURN (SELECT count(*) FROM workspaces WHERE org_id = v_org);
      END IF;
      RAISE EXCEPTION 'unknown plan metric %%', p_metric USING ERRCODE = '22023';
    END
    $body$
  $f$, current_schema());

  -- As 0192, with steps and AI spend counted day by day before the live window, and runs
  -- through relay_plan_usage's same rule.
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION relay_org_usage(p_user text, p_counters boolean, p_ai_meter text)
      RETURNS TABLE (metric text, workspace_id text, used bigint)
      LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
    #variable_conflict use_column
    DECLARE
      v_org text;
      v_month date := date_trunc('month', now() AT TIME ZONE 'UTC')::date;
      v_live date;
      v_month_at timestamptz := v_month::timestamp AT TIME ZONE 'UTC';
      v_live_at timestamptz;
      v_operator boolean;
      v_kb jsonb := '{}';
    BEGIN
      IF p_ai_meter IS NULL OR p_ai_meter NOT IN ('ai_spend_micros', 'ai_operator_spend_micros') THEN
        RAISE EXCEPTION 'unknown AI meter %%', p_ai_meter USING ERRCODE = '22023';
      END IF;
      v_operator := p_ai_meter = 'ai_operator_spend_micros';
      SELECT w.org_id INTO v_org FROM workspaces w
       WHERE w.id = current_setting('relay.workspace_id', true);
      IF v_org IS NULL THEN
        RAISE EXCEPTION 'relay_org_usage needs relay.workspace_id' USING ERRCODE = '42501';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM org_memberships om
                      WHERE om.org_id = v_org AND om.user_id = p_user
                        AND om.role IN ('owner', 'admin')) THEN
        RAISE EXCEPTION 'only the org''s owners and admins read its usage' USING ERRCODE = '42501';
      END IF;
      v_live := CASE WHEN p_counters
                  THEN greatest(v_month, (now() AT TIME ZONE 'UTC')::date - 1)
                  ELSE v_month END;
      v_live_at := v_live::timestamp AT TIME ZONE 'UTC';
      -- Knowledge bases exist only on a pgvector server (0105), so their tables may be missing.
      IF to_regclass('kb_chunks') IS NOT NULL THEN
        EXECUTE $kb$
          SELECT coalesce(jsonb_object_agg(k.workspace_id, k.n), '{}')
            FROM (SELECT c.workspace_id,
                         sum(pg_column_size(c.text) + pg_column_size(c.embedding))::bigint AS n
                    FROM kb_chunks c JOIN workspaces w ON w.id = c.workspace_id
                   WHERE w.org_id = $1
                   GROUP BY c.workspace_id) k
        $kb$ INTO v_kb USING v_org;
      END IF;

      RETURN QUERY
      WITH ws AS (
        SELECT w.id FROM workspaces w WHERE w.org_id = v_org
      ), spend AS (
        SELECT l.workspace_id, l.cost_micros, l.created_at
          FROM ai_cost_ledger l
         WHERE l.workspace_id IN (SELECT id FROM ws) AND l.created_at >= v_month_at
           AND (l.operator_key OR NOT v_operator)
        UNION ALL
        -- As relay_usage_count (0180) counts both AI meters: calls outside runs are booked only
        -- on the operator's key, so each meter's counter holds them, and the live part must too.
        SELECT o.workspace_id, o.cost_micros, o.created_at
          FROM ai_operator_usage o
         WHERE o.workspace_id IN (SELECT id FROM ws) AND o.created_at >= v_month_at
      ), live_steps AS (
        SELECT s.workspace_id, s.started_at FROM steps s
         WHERE s.workspace_id IN (SELECT id FROM ws) AND s.started_at >= v_month_at
           AND s.carried_from_run_id IS NULL
      ), days AS (
        -- As relay_plan_usage: the rollup closes a day for every org at once, so a closed day
        -- with no row of this org had no use of it.
        SELECT g::date AS day,
               EXISTS (SELECT 1 FROM org_usage_daily c WHERE c.day = g::date AND c.closed) AS closed
          FROM generate_series(v_month, v_live - 1, interval '1 day') g
      ), live_day AS (
        SELECT 'steps'::text AS meter, (s.started_at AT TIME ZONE 'UTC')::date AS day,
               count(*)::bigint AS n
          FROM live_steps s WHERE s.started_at < v_live_at
           AND (s.started_at AT TIME ZONE 'UTC')::date IN (SELECT day FROM days WHERE NOT closed)
         GROUP BY 2
        UNION ALL
        SELECT p_ai_meter, (s.created_at AT TIME ZONE 'UTC')::date,
               coalesce(sum(s.cost_micros), 0)::bigint
          FROM spend s WHERE s.created_at < v_live_at
           AND (s.created_at AT TIME ZONE 'UTC')::date IN (SELECT day FROM days WHERE NOT closed)
         GROUP BY 2
      ), counted AS (
        -- A closed day is its counter; a day the rollup never closed is its stored rows, never
        -- less than a partial counter.
        SELECT m.meter, coalesce(sum(CASE WHEN u.closed OR d.closed THEN coalesce(u.value, 0)
                 ELSE greatest(coalesce(u.value, 0), coalesce(l.n, 0)) END), 0)::bigint AS n
          FROM days d
         CROSS JOIN (VALUES ('steps'::text), (p_ai_meter)) m (meter)
          LEFT JOIN org_usage_daily u
            ON u.org_id = v_org AND u.day = d.day AND u.meter = m.meter
          LEFT JOIN live_day l ON l.meter = m.meter AND l.day = d.day
         GROUP BY m.meter
      ), split AS (
        SELECT 'runs'::text AS m, w.id AS ws_id,
               (SELECT count(*) FROM runs r
                 WHERE r.workspace_id = w.id AND r.created_at >= v_month_at)::bigint AS n
          FROM ws w
        UNION ALL
        SELECT 'steps', w.id,
               (SELECT count(*) FROM live_steps s WHERE s.workspace_id = w.id)::bigint
          FROM ws w
        UNION ALL
        SELECT 'ai_spend_micros', w.id,
               (SELECT coalesce(sum(s.cost_micros), 0) FROM spend s WHERE s.workspace_id = w.id)::bigint
          FROM ws w
        UNION ALL
        SELECT 'members', w.id,
               (SELECT count(*) FROM workspace_memberships m WHERE m.workspace_id = w.id)::bigint
          FROM ws w
        UNION ALL
        SELECT 'workflows', w.id,
               (SELECT count(*) FROM workflows f WHERE f.workspace_id = w.id)::bigint
          FROM ws w
        UNION ALL
        SELECT 'storage_bytes', w.id,
               (coalesce((SELECT sum(pg_column_size(r.input)) FROM runs r
                           WHERE r.workspace_id = w.id), 0)
              + coalesce((SELECT sum(pg_column_size(s.output)) FROM runs r
                            JOIN steps s ON s.run_id = r.id
                           WHERE r.workspace_id = w.id), 0)
              + coalesce((SELECT sum(pg_column_size(x.data)) FROM workflow_samples x
                           WHERE x.workspace_id = w.id), 0)
              + coalesce((v_kb ->> w.id)::bigint, 0))::bigint
          FROM ws w
      )
      SELECT t.m, NULL::text, t.n FROM (
        SELECT 'runs'::text AS m, relay_plan_usage('runs', p_counters) AS n
        UNION ALL
        SELECT 'steps',
               coalesce((SELECT c.n FROM counted c WHERE c.meter = 'steps'), 0)
             + (SELECT count(*) FROM live_steps s WHERE s.started_at >= v_live_at)
        UNION ALL
        SELECT 'ai_spend_micros',
               coalesce((SELECT c.n FROM counted c WHERE c.meter = p_ai_meter), 0)
             + (SELECT coalesce(sum(s.cost_micros), 0) FROM spend s
                 WHERE s.created_at >= v_live_at)::bigint
        UNION ALL
        SELECT 'members', relay_plan_usage('members', p_counters)
        UNION ALL
        SELECT 'workspaces', relay_plan_usage('workspaces', p_counters)
        UNION ALL
        SELECT 'workflows', relay_plan_usage('workflows', p_counters)
        UNION ALL
        SELECT 'storage_bytes', (SELECT coalesce(sum(s.n), 0) FROM split s
                                  WHERE s.m = 'storage_bytes')::bigint
      ) t
      UNION ALL
      SELECT s.m, s.ws_id, s.n FROM split s;
    END
    $body$
  $f$, current_schema());

  -- As 0138, with the streak's start taken from the event.
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION relay_billing_apply(
      p_event_id text, p_type text, p_created timestamptz, p_org_id text, p_customer_id text,
      p_subscription_id text, p_status text, p_plan_key text, p_limits jsonb)
      RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
    DECLARE
      cur org_billing%%ROWTYPE;
      result text;
    BEGIN
      -- Billing sets self-serve plans only; contact and unlimited are the operator's.
      IF p_plan_key IS NOT NULL AND (p_plan_key NOT IN ('free', 'team') OR p_limits IS NULL) THEN
        RAISE EXCEPTION 'billing may set only the free or team plan, with limits'
          USING ERRCODE = 'check_violation';
      END IF;
      INSERT INTO stripe_events (event_id, type) VALUES (p_event_id, p_type)
        ON CONFLICT (event_id) DO NOTHING;
      IF NOT FOUND THEN
        RETURN 'duplicate';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM organizations WHERE id = p_org_id) THEN
        result := 'unknown_org';
      ELSIF EXISTS (SELECT 1 FROM org_billing
                     WHERE org_id <> p_org_id
                       AND (stripe_customer_id = p_customer_id
                            OR stripe_subscription_id = p_subscription_id)) THEN
        result := 'mismatch';
      ELSE
        INSERT INTO org_billing (org_id) VALUES (p_org_id) ON CONFLICT (org_id) DO NOTHING;
        SELECT * INTO cur FROM org_billing WHERE org_id = p_org_id FOR UPDATE;
        IF cur.stripe_subscription_id IS NOT NULL
           AND cur.stripe_subscription_id <> p_subscription_id
           AND cur.status IN ('active', 'past_due') THEN
          result := 'superseded';
        ELSIF cur.last_event_at IS NOT NULL AND cur.last_event_at > p_created THEN
          result := 'stale';
        ELSE
          -- The mismatch check above takes no lock; a racing event for another org can still
          -- claim the same customer or subscription, and the unique key then decides.
          BEGIN
          UPDATE org_billing SET
            stripe_customer_id = p_customer_id,
            stripe_subscription_id = p_subscription_id,
            status = p_status,
            -- A failing streak keeps its start, so redeliveries can't push read-only back, and
            -- starts when Stripe saw the failure, not when the event reached us; a clock ahead
            -- of ours never starts it in the future.
            past_due_since = CASE WHEN p_status <> 'past_due' THEN NULL
                                  ELSE coalesce(cur.past_due_since, least(p_created, now())) END,
            last_event_at = p_created,
            updated_at = now()
           WHERE org_id = p_org_id;
          IF p_plan_key IS NOT NULL THEN
            INSERT INTO org_plans (org_id, plan_key, limits, updated_at)
            VALUES (p_org_id, p_plan_key, p_limits, now())
            ON CONFLICT (org_id) DO UPDATE
              SET plan_key = EXCLUDED.plan_key, limits = EXCLUDED.limits, updated_at = now()
              -- An operator-set plan (contact, unlimited) outranks the subscription.
              WHERE org_plans.plan_key IN ('free', 'team');
          END IF;
          result := 'applied';
          EXCEPTION WHEN unique_violation THEN
            result := 'mismatch';
          END;
        END IF;
      END IF;
      UPDATE stripe_events SET outcome = result WHERE event_id = p_event_id;
      RETURN result;
    END
    $body$
  $f$, current_schema());

  -- As 0139, less the counters whose first send is past the window.
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION relay_meter_pending(p_since date, p_meters text[], p_limit integer,
                                        p_after_day date, p_after_org text, p_after_meter text)
      RETURNS TABLE (org_id text, day date, meter text, value bigint, customer_id text)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
      SELECT u.org_id, u.day, u.meter, u.value, b.stripe_customer_id
        FROM org_usage_daily u
        JOIN org_billing b ON b.org_id = u.org_id
       WHERE u.closed
         AND u.day >= p_since
         AND u.meter = ANY (p_meters)
         AND (p_after_day IS NULL
              OR (u.day, u.org_id, u.meter) > (p_after_day, p_after_org, p_after_meter))
         AND u.value > 0
         AND b.stripe_customer_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM stripe_meter_reports r
                          WHERE r.org_id = u.org_id AND r.day = u.day AND r.meter = u.meter)
         AND NOT EXISTS (SELECT 1 FROM stripe_meter_attempts a
                          WHERE a.org_id = u.org_id AND a.day = u.day AND a.meter = u.meter
                            AND a.first_attempt_at <= now() - interval '23 hours')
       ORDER BY u.day, u.org_id, u.meter
       LIMIT least(greatest(p_limit, 0), 1000)
    $body$
  $f$, current_schema());

  -- Records a send before it goes out, keeping the first time: 'first' when no earlier send is
  -- on record, 'again' while Stripe still dedupes the identifier (23 hours of its 24, for clock
  -- and request time), 'expired' after, when a send could bill again. Commits on its own, so a
  -- crash after the send still leaves it.
  EXECUTE format($f$
    CREATE FUNCTION relay_meter_attempt(p_org_id text, p_day date, p_meter text) RETURNS text
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
    DECLARE
      v_first timestamptz;
    BEGIN
      INSERT INTO stripe_meter_attempts (org_id, day, meter) VALUES (p_org_id, p_day, p_meter)
      ON CONFLICT (org_id, day, meter) DO NOTHING;
      IF FOUND THEN
        RETURN 'first';
      END IF;
      SELECT first_attempt_at INTO v_first FROM stripe_meter_attempts
       WHERE org_id = p_org_id AND day = p_day AND meter = p_meter;
      RETURN CASE WHEN v_first > now() - interval '23 hours' THEN 'again' ELSE 'expired' END;
    END
    $body$
  $f$, current_schema());

  -- Forgets a first send Stripe refused outright, so the counter is pending again with no clock
  -- running. Never called after an unclear outcome, when Stripe may hold the event.
  EXECUTE format($f$
    CREATE FUNCTION relay_meter_attempt_clear(p_org_id text, p_day date, p_meter text)
      RETURNS void
      LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
      DELETE FROM stripe_meter_attempts
       WHERE org_id = p_org_id AND day = p_day AND meter = p_meter
    $body$
  $f$, current_schema());

  -- Records the Checkout session just opened for the transaction's org and answers the one it
  -- replaces, which the api then expires. Under the org's billing row lock, so two at once each
  -- see the other's.
  EXECUTE format($f$
    CREATE FUNCTION relay_checkout_opened(p_session_id text) RETURNS text
      LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
    DECLARE
      v_org text;
      v_prev text;
    BEGIN
      SELECT org_id INTO v_org FROM workspaces
       WHERE id = current_setting('relay.workspace_id', true);
      IF v_org IS NULL THEN
        RAISE EXCEPTION 'relay_checkout_opened needs relay.workspace_id' USING ERRCODE = '42501';
      END IF;
      INSERT INTO org_billing (org_id) VALUES (v_org) ON CONFLICT (org_id) DO NOTHING;
      SELECT checkout_session_id INTO v_prev FROM org_billing WHERE org_id = v_org FOR UPDATE;
      UPDATE org_billing SET checkout_session_id = p_session_id WHERE org_id = v_org;
      RETURN v_prev;
    END
    $body$
  $f$, current_schema());

  -- Puts a session another tab opened and already paid back in place of the caller's own, so a
  -- retry before its event is refused; only while the caller's is still stored, so a session a
  -- third tab opened since is never replaced. Answers whether it was put back.
  EXECUTE format($f$
    CREATE FUNCTION relay_checkout_put_back(p_paid_id text, p_own_id text) RETURNS boolean
      LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
    DECLARE
      v_org text;
    BEGIN
      SELECT org_id INTO v_org FROM workspaces
       WHERE id = current_setting('relay.workspace_id', true);
      IF v_org IS NULL THEN
        RAISE EXCEPTION 'relay_checkout_put_back needs relay.workspace_id' USING ERRCODE = '42501';
      END IF;
      UPDATE org_billing SET checkout_session_id = p_paid_id
       WHERE org_id = v_org AND checkout_session_id = p_own_id;
      RETURN FOUND;
    END
    $body$
  $f$, current_schema());

  -- Counters sent at least once, past the window and never recorded: Stripe may or may not have
  -- them, so an operator checks before recording or resending. Oldest first, at most 100.
  EXECUTE format($f$
    CREATE FUNCTION relay_meter_unresolved(p_since date)
      RETURNS TABLE (org_id text, day date, meter text, value bigint, customer_id text)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
      SELECT a.org_id, a.day, a.meter, coalesce(u.value, 0), b.stripe_customer_id
        FROM stripe_meter_attempts a
        JOIN org_billing b ON b.org_id = a.org_id
        LEFT JOIN org_usage_daily u
          ON u.org_id = a.org_id AND u.day = a.day AND u.meter = a.meter
       WHERE a.day >= p_since
         AND a.first_attempt_at <= now() - interval '23 hours'
         AND b.stripe_customer_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM stripe_meter_reports r
                          WHERE r.org_id = a.org_id AND r.day = a.day AND r.meter = a.meter)
       ORDER BY a.day, a.org_id, a.meter
       LIMIT 100
    $body$
  $f$, current_schema());
END
$$;
REVOKE ALL ON FUNCTION relay_meter_attempt(text, date, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION relay_meter_attempt(text, date, text) TO relay_api;
REVOKE ALL ON FUNCTION relay_meter_attempt_clear(text, date, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION relay_meter_attempt_clear(text, date, text) TO relay_api;
REVOKE ALL ON FUNCTION relay_checkout_opened(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION relay_checkout_opened(text) TO relay_api;
REVOKE ALL ON FUNCTION relay_checkout_put_back(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION relay_checkout_put_back(text, text) TO relay_api;
REVOKE ALL ON FUNCTION relay_meter_unresolved(date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION relay_meter_unresolved(date) TO relay_api;
REVOKE ALL ON FUNCTION relay_org_members_full(text) FROM PUBLIC;
