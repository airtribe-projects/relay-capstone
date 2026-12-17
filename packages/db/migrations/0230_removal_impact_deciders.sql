-- Up Migration
-- REQ-733 (D-3497, #1624). The removal impact counted every other person the pinned policy names
-- who is still in the workspace as able to finish a gate, but the decision path needs at least
-- approver on the workflow and, under RELAY_NO_SELF_APPROVAL, refuses the run's starter. So:
-- * another person counts only with approver or more on the run's workflow: the workspace role,
--   lowered by a viewer project cap above the workflow (never for admins and owners), raised by a
--   workflow grant, as the api's roleOnWorkflow works it out;
-- * with p_no_self_approval the run's starter doesn't count either.
-- The three-argument signature stays for api pods still calling it during a rollout; it now asks
-- the new one with self-approval allowed. Both read only; no locks.
SET lock_timeout = '5s';

DO $$
BEGIN
  -- As 0199's, with the two changes above in others_left.
  EXECUTE format($f$
    CREATE FUNCTION relay_org_member_removal_impact(p_user text, p_org_id text, p_target text,
                                                    p_no_self_approval boolean)
      RETURNS TABLE (allowed boolean, blocked text, api_keys integer, approvals_named integer,
                     approvals_stalled integer, approvals_voted integer)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
      WITH ws AS (SELECT id FROM workspaces WHERE org_id = p_org_id),
      target AS (
        SELECT coalesce(
                 (SELECT role FROM org_memberships WHERE org_id = p_org_id AND user_id = p_target),
                 (SELECT 'member' FROM workspace_memberships
                   WHERE user_id = p_target AND workspace_id IN (SELECT id FROM ws) LIMIT 1))
                 AS role),
      gates AS (
        SELECT a.id, a.workspace_id, pin.required_approvals AS required,
               (p_target = ANY (people.ids)) AS named,
               EXISTS (SELECT 1 FROM approval_votes v
                        WHERE v.approval_id = a.id AND v.user_id = p_target) AS voted,
               (SELECT count(*) FROM approval_votes v
                 WHERE v.approval_id = a.id AND v.user_id <> p_target) AS others_voted,
               (SELECT count(DISTINCT u) FROM unnest(people.ids) u
                 WHERE u <> p_target
                   AND NOT (p_no_self_approval AND u IS NOT DISTINCT FROM r.triggered_by_user_id)
                   AND EXISTS (
                     SELECT 1 FROM workspace_memberships m
                       JOIN workflows wf ON wf.id = r.workflow_id AND wf.workspace_id = a.workspace_id
                      WHERE m.workspace_id = a.workspace_id AND m.user_id = u
                        -- A workflow grant is approver or editor, enough either way.
                        AND (EXISTS (SELECT 1 FROM workflow_grants g
                                      WHERE g.workspace_id = a.workspace_id AND g.user_id = u
                                        AND g.workflow_id = wf.id)
                             OR (m.role <> 'viewer'
                                 AND (m.role IN ('admin', 'owner') OR NOT EXISTS (
                                   -- A viewer cap on the workflow's project or one above it.
                                   WITH RECURSIVE up (id, depth) AS (
                                     SELECT wf.project_id, 1
                                     UNION ALL
                                     SELECT p.parent_id, up.depth + 1 FROM projects p
                                       JOIN up ON p.id = up.id AND p.workspace_id = a.workspace_id
                                      WHERE p.parent_id IS NOT NULL AND up.depth < 6)
                                   SELECT 1 FROM project_grants c JOIN up ON c.project_id = up.id
                                    WHERE c.workspace_id = a.workspace_id AND c.user_id = u
                                      AND c.role = 'viewer')))))
                   AND NOT EXISTS (SELECT 1 FROM approval_votes v
                                    WHERE v.approval_id = a.id AND v.user_id = u)) AS others_left
          FROM approvals a
          JOIN runs r ON r.id = a.run_id
          CROSS JOIN LATERAL (
            SELECT p.required_approvals, p.approver_user_ids, p.escalation_user_ids,
                   p.assignee_input_path
              FROM approval_policies p
             WHERE p.workspace_id = a.workspace_id
               AND p.workflow_id = r.workflow_id
               AND p.node_id = a.node_id
               AND p.created_at <= r.created_at
             ORDER BY p.version DESC
             LIMIT 1) pin
          -- The assignee the run's input names counts as the decision path reads it (0088).
          CROSS JOIN LATERAL (
            SELECT pin.approver_user_ids || pin.escalation_user_ids
                   || coalesce((SELECT array_agg(u.id) FROM users u
                                 JOIN workspace_memberships m
                                   ON m.user_id = u.id AND m.workspace_id = a.workspace_id
                                WHERE pin.assignee_input_path IS NOT NULL
                                  AND u.disabled_at IS NULL
                                  AND jsonb_typeof(r.input #> string_to_array(pin.assignee_input_path, '.')) = 'string'
                                  AND lower(u.email) = lower(r.input #>> string_to_array(pin.assignee_input_path, '.'))),
                               '{}') AS ids) people
         WHERE a.workspace_id IN (SELECT id FROM ws) AND a.status = 'pending')
      SELECT
        true,
        CASE
          WHEN target.role IS NULL THEN 'not_member'
          WHEN target.role = 'owner' THEN 'protected'
          WHEN EXISTS (
            SELECT 1 FROM workspace_memberships m
             WHERE m.workspace_id IN (SELECT id FROM ws) AND m.user_id = p_target
               AND m.role = 'owner'
               AND NOT EXISTS (SELECT 1 FROM workspace_memberships o
                                WHERE o.workspace_id = m.workspace_id AND o.role = 'owner'
                                  AND o.user_id <> p_target))
            THEN 'last_owner'
        END,
        (SELECT count(*)::integer FROM api_keys k
          WHERE k.workspace_id IN (SELECT id FROM ws)
            AND k.created_by_user_id = p_target AND k.revoked_at IS NULL
            AND (k.expires_at IS NULL OR k.expires_at > now())),
        (SELECT count(*)::integer FROM gates WHERE named AND NOT voted),
        (SELECT count(*)::integer FROM gates
          WHERE named AND NOT voted AND others_left + others_voted < required),
        (SELECT count(*)::integer FROM gates WHERE voted)
      FROM target
      LEFT JOIN LATERAL (SELECT role FROM org_memberships
                          WHERE org_id = p_org_id AND user_id = p_user) caller ON true
      -- Nothing at all for anyone else: no row is read as denied, and no count is worked out.
      WHERE caller.role IN ('owner', 'admin') OR (p_user = p_target AND target.role IS NOT NULL)
    $body$
  $f$, current_schema());

  -- What api pods from before this migration call; self-approval allowed, as they never passed it.
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION relay_org_member_removal_impact(p_user text, p_org_id text,
                                                               p_target text)
      RETURNS TABLE (allowed boolean, blocked text, api_keys integer, approvals_named integer,
                     approvals_stalled integer, approvals_voted integer)
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
      SELECT * FROM relay_org_member_removal_impact(p_user, p_org_id, p_target, false)
    $body$
  $f$, current_schema());
END
$$;
REVOKE ALL ON FUNCTION relay_org_member_removal_impact(text, text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION relay_org_member_removal_impact(text, text, text, boolean) TO relay_api;
