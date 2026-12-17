-- Up Migration
-- REQ-733 (D-3440, #1610). An undo of an org member removal puts back exactly what that removal
-- took, and nothing a later act took away:
-- * A key comes back only while api_keys.removal_id still names the removal (and, as in 0199,
--   it is still revoked as of the removal). Any revoke through the keys api clears it, even of a
--   key the removal had already revoked, which leaves the timestamp 0199 compared untouched.
-- * The member's project caps and workflow grants, which the membership delete cascades away,
--   are kept on the removal and put back for projects and workflows that still exist.
-- * The removal's id comes from the caller and the undo may name it, so an undo offered for one
--   removal can't reverse a later removal of the same person.
-- * A rejoin of the org or any of its workspaces another way marks the person's open removals
--   (rejoined_at), and the undo refuses a marked one: after a workspace-only rejoin and a
--   workspace removal it would otherwise bring back the org role and every other workspace.
-- * Removals still open at deploy are closed: they kept no caps or grants, and their undo would
--   put the member back without them.
-- And an org admin lowering someone's workspace role revokes their keys there holding a scope
-- the new role could not use (D-3422's rule, passed in by the api per workspace).
-- Locks are 0157's and 0199's, in the same order; the new writes all come after the removal row.
-- The rejoin trigger writes removal rows under the inserting path's workspace member lock (every
-- path that adds a membership holds one of the org's), which the removal and undo take before.
SET lock_timeout = '5s';

ALTER TABLE api_keys ADD COLUMN removal_id text;
ALTER TABLE org_member_removals
  -- [{"workspace_id", "project_id", "role", "created_by", "created_at"}]
  ADD COLUMN project_caps jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(project_caps) = 'array'),
  -- [{"workspace_id", "workflow_id", "role", "created_at"}]
  ADD COLUMN workflow_grants jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(workflow_grants) = 'array'),
  -- Set when the person comes back to the org or one of its workspaces while this is open.
  ADD COLUMN rejoined_at timestamptz;

-- Fails safe: an undo of these would skip the caps and grants they never kept.
UPDATE org_member_removals SET closed_at = now() WHERE closed_at IS NULL;

DROP FUNCTION relay_remove_org_member(text, text, text);
DROP FUNCTION relay_undo_org_member_removal(text, text, text);

DO $$
BEGIN
  -- As 0199's; p_removal names the removal row (one is made when null), and the caps and grants
  -- the membership delete takes are kept with it.
  EXECUTE format($f$
    CREATE FUNCTION relay_remove_org_member(p_user text, p_org_id text, p_target text,
                                            p_removal text DEFAULT NULL)
      RETURNS text
      LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
    DECLARE
      v_caller text;
      v_target text;
      v_org_role text;
      v_joined timestamptz;
      v_ws text;
      v_roles jsonb;
      v_caps jsonb;
      v_grants jsonb;
      v_keys text[];
      v_removal text;
    BEGIN
      IF p_removal IS NOT NULL AND p_removal !~ '^rmv_' THEN
        RAISE EXCEPTION 'a removal id starts rmv_' USING ERRCODE = '22023';
      END IF;
      PERFORM pg_advisory_xact_lock(hashtextextended('relay.org_member:' || p_org_id || ':' || p_target, 0));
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
      v_org_role := v_target;
      IF v_target IS NULL AND EXISTS (
        SELECT 1 FROM workspace_memberships m JOIN workspaces w ON w.id = m.workspace_id
         WHERE w.org_id = p_org_id AND m.user_id = p_target)
      THEN
        v_target := 'member';
      END IF;
      IF p_target = p_user THEN
        v_caller := v_target;
      END IF;
      IF v_caller IS NULL OR (p_target <> p_user AND v_caller NOT IN ('owner', 'admin')) THEN
        RETURN 'denied';
      END IF;
      IF v_target IS NULL THEN
        RETURN 'not_member';
      END IF;
      IF v_target = 'owner' THEN
        RETURN 'protected';
      END IF;
      IF EXISTS (
        SELECT 1 FROM workspace_memberships m
          JOIN workspaces w ON w.id = m.workspace_id
         WHERE w.org_id = p_org_id AND m.user_id = p_target AND m.role = 'owner'
           AND NOT EXISTS (
             SELECT 1 FROM workspace_memberships o
              WHERE o.workspace_id = m.workspace_id AND o.role = 'owner'
                AND o.user_id <> p_target))
      THEN
        RETURN 'last_owner';
      END IF;
      -- Leaving keeps nothing, so its keys name no removal either.
      IF p_target <> p_user THEN
        v_removal := coalesce(p_removal, 'rmv_' || replace(gen_random_uuid()::text, '-', ''));
      END IF;
      SELECT created_at INTO v_joined FROM org_memberships
       WHERE org_id = p_org_id AND user_id = p_target;
      SELECT coalesce(jsonb_agg(jsonb_build_object('workspace_id', m.workspace_id,
                                                   'role', m.role,
                                                   'joined_at', m.created_at)
                                ORDER BY m.workspace_id), '[]'::jsonb)
        INTO v_roles
        FROM workspace_memberships m JOIN workspaces w ON w.id = m.workspace_id
       WHERE w.org_id = p_org_id AND m.user_id = p_target;
      SELECT coalesce(jsonb_agg(jsonb_build_object('workspace_id', g.workspace_id,
                                                   'project_id', g.project_id,
                                                   'role', g.role,
                                                   'created_by', g.created_by,
                                                   'created_at', g.created_at)
                                ORDER BY g.workspace_id, g.project_id), '[]'::jsonb)
        INTO v_caps
        FROM project_grants g JOIN workspaces w ON w.id = g.workspace_id
       WHERE w.org_id = p_org_id AND g.user_id = p_target;
      SELECT coalesce(jsonb_agg(jsonb_build_object('workspace_id', g.workspace_id,
                                                   'workflow_id', g.workflow_id,
                                                   'role', g.role,
                                                   'created_at', g.created_at)
                                ORDER BY g.workspace_id, g.workflow_id), '[]'::jsonb)
        INTO v_grants
        FROM workflow_grants g JOIN workspaces w ON w.id = g.workspace_id
       WHERE w.org_id = p_org_id AND g.user_id = p_target;
      DELETE FROM workspace_memberships m
       USING workspaces w
       WHERE w.id = m.workspace_id AND w.org_id = p_org_id AND m.user_id = p_target;
      WITH revoked AS (
        UPDATE api_keys k SET revoked_at = now(), removal_id = v_removal
          FROM workspaces w
         WHERE w.id = k.workspace_id AND w.org_id = p_org_id
           AND k.created_by_user_id = p_target AND k.revoked_at IS NULL
        RETURNING k.id)
      SELECT coalesce(array_agg(id ORDER BY id), '{}') INTO v_keys FROM revoked;
      UPDATE users u SET last_workspace_id = NULL
        FROM workspaces w
       WHERE u.id = p_target AND w.id = u.last_workspace_id AND w.org_id = p_org_id;
      DELETE FROM org_memberships WHERE org_id = p_org_id AND user_id = p_target;
      UPDATE org_member_removals SET closed_at = now()
       WHERE org_id = p_org_id AND user_id = p_target AND closed_at IS NULL;
      IF p_target <> p_user THEN
        INSERT INTO org_member_removals (id, org_id, user_id, removed_by, org_role, org_joined_at,
                                         workspace_roles, revoked_key_ids, project_caps,
                                         workflow_grants)
        VALUES (v_removal, p_org_id, p_target, p_user, v_org_role, v_joined, v_roles, v_keys,
                v_caps, v_grants);
      END IF;
      RETURN 'done';
    END
    $body$
  $f$, current_schema());

  -- As 0199's, and with p_removal only that removal is put back: 'not_found' once it is closed,
  -- out of its window, or not the latest. Caps and grants come back for projects and workflows
  -- that still exist in a workspace they are back in; keys only while they still name it.
  EXECUTE format($f$
    CREATE FUNCTION relay_undo_org_member_removal(p_user text, p_org_id text, p_target text,
                                                  p_removal text DEFAULT NULL)
      RETURNS text
      LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
    DECLARE
      v_caller text;
      v_ws text;
      v_removal org_member_removals%%ROWTYPE;
      v_restored integer;
    BEGIN
      PERFORM pg_advisory_xact_lock(hashtextextended('relay.org_member:' || p_org_id || ':' || p_target, 0));
      FOR v_ws IN SELECT id FROM workspaces WHERE org_id = p_org_id ORDER BY id LOOP
        PERFORM pg_advisory_xact_lock(hashtextextended('relay.members:' || v_ws, 0));
      END LOOP;
      PERFORM 1 FROM users WHERE id IN (p_user, p_target) ORDER BY id FOR NO KEY UPDATE;
      SELECT max(role) FILTER (WHERE user_id = p_user)
        INTO v_caller
        FROM (SELECT user_id, role FROM org_memberships
               WHERE org_id = p_org_id AND user_id IN (p_user, p_target)
               ORDER BY user_id FOR UPDATE) locked;
      PERFORM 1 FROM organizations WHERE id = p_org_id FOR NO KEY UPDATE;
      IF v_caller IS NULL OR v_caller NOT IN ('owner', 'admin') OR p_target = p_user THEN
        RETURN 'denied';
      END IF;
      SELECT * INTO v_removal FROM org_member_removals
       WHERE org_id = p_org_id AND user_id = p_target AND closed_at IS NULL
         -- The contract's MEMBER_REMOVAL_UNDO_SECONDS, which the dialog shows.
         AND removed_at > now() - interval '15 minutes'
       ORDER BY removed_at DESC
       LIMIT 1
       FOR UPDATE;
      IF NOT FOUND OR v_removal.id <> coalesce(p_removal, v_removal.id) THEN
        RETURN 'not_found';
      END IF;
      IF EXISTS (SELECT 1 FROM org_memberships WHERE org_id = p_org_id AND user_id = p_target)
         OR EXISTS (SELECT 1 FROM workspace_memberships m JOIN workspaces w ON w.id = m.workspace_id
                     WHERE w.org_id = p_org_id AND m.user_id = p_target)
      THEN
        RETURN 'already_member';
      END IF;
      -- Back and gone again since: what this removal kept is no longer what they had.
      IF v_removal.rejoined_at IS NOT NULL THEN
        RETURN 'not_found';
      END IF;
      IF v_removal.org_role IS NOT NULL THEN
        INSERT INTO org_memberships (user_id, org_id, role, created_at)
        VALUES (p_target, p_org_id, v_removal.org_role, v_removal.org_joined_at);
      END IF;
      INSERT INTO workspace_memberships (workspace_id, user_id, role, created_at)
      SELECT r.workspace_id, p_target, r.role, r.joined_at
        FROM jsonb_to_recordset(v_removal.workspace_roles)
               AS r(workspace_id text, role text, joined_at timestamptz)
        JOIN workspaces w ON w.id = r.workspace_id AND w.org_id = p_org_id;
      GET DIAGNOSTICS v_restored = ROW_COUNT;
      -- Nothing left to put them back into: leave the removal as it was and say so.
      IF v_removal.org_role IS NULL AND v_restored = 0 THEN
        RETURN 'not_found';
      END IF;
      -- Only where the membership just came back, so a cap or grant never names a workspace
      -- that moved out of the org meanwhile.
      INSERT INTO project_grants (workspace_id, project_id, user_id, role, created_by, created_at)
      SELECT c.workspace_id, c.project_id, p_target, c.role, c.created_by, c.created_at
        FROM jsonb_to_recordset(v_removal.project_caps)
               AS c(workspace_id text, project_id text, role text, created_by text,
                    created_at timestamptz)
        JOIN workspace_memberships m ON m.workspace_id = c.workspace_id AND m.user_id = p_target
        JOIN projects p ON p.id = c.project_id AND p.workspace_id = c.workspace_id;
      INSERT INTO workflow_grants (workspace_id, workflow_id, user_id, role, created_at)
      SELECT g.workspace_id, g.workflow_id, p_target, g.role, g.created_at
        FROM jsonb_to_recordset(v_removal.workflow_grants)
               AS g(workspace_id text, workflow_id text, role text, created_at timestamptz)
        JOIN workspace_memberships m ON m.workspace_id = g.workspace_id AND m.user_id = p_target
        JOIN workflows f ON f.id = g.workflow_id AND f.workspace_id = g.workspace_id;
      UPDATE api_keys k SET revoked_at = NULL, removal_id = NULL
        FROM workspaces w
       WHERE w.id = k.workspace_id AND w.org_id = p_org_id
         AND k.id = ANY (v_removal.revoked_key_ids)
         AND k.removal_id = v_removal.id AND k.revoked_at = v_removal.removed_at;
      UPDATE org_member_removals SET closed_at = now() WHERE id = v_removal.id;
      RETURN 'done';
    END
    $body$
  $f$, current_schema());

  -- As 0157's, and a workspace role it sets also revokes the target's live keys there holding
  -- any scope in that entry's revoke_key_scopes (D-3422's keyScopesBeyond for the new role).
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
      IF p_org_role IS NOT NULL THEN
        INSERT INTO org_memberships (user_id, org_id, role) VALUES (p_target, p_org_id, p_org_role)
        ON CONFLICT (user_id, org_id) DO UPDATE SET role = EXCLUDED.role
          WHERE org_memberships.role <> EXCLUDED.role;
      END IF;
      RETURN 'done';
    END
    $body$
  $f$, current_schema());

  -- The api holds no grant on the removals, so the trigger runs as the owner. Each statement is
  -- planned when it first runs, so the branch for the other table never reads a missing column.
  EXECUTE format($f$
    CREATE FUNCTION relay_member_rejoined() RETURNS trigger
      LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
    BEGIN
      IF TG_TABLE_NAME = 'org_memberships' THEN
        UPDATE org_member_removals SET rejoined_at = now()
         WHERE org_id = NEW.org_id AND user_id = NEW.user_id
           AND closed_at IS NULL AND rejoined_at IS NULL;
      ELSE
        UPDATE org_member_removals r SET rejoined_at = now()
          FROM workspaces w
         WHERE w.id = NEW.workspace_id AND r.org_id = w.org_id AND r.user_id = NEW.user_id
           AND r.closed_at IS NULL AND r.rejoined_at IS NULL;
      END IF;
      RETURN NULL;
    END
    $body$
  $f$, current_schema());
END
$$;
REVOKE ALL ON FUNCTION relay_member_rejoined() FROM PUBLIC;
CREATE TRIGGER org_memberships_rejoined AFTER INSERT ON org_memberships
  FOR EACH ROW EXECUTE FUNCTION relay_member_rejoined();
CREATE TRIGGER workspace_memberships_rejoined AFTER INSERT ON workspace_memberships
  FOR EACH ROW EXECUTE FUNCTION relay_member_rejoined();
REVOKE ALL ON FUNCTION relay_remove_org_member(text, text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION relay_undo_org_member_removal(text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION relay_remove_org_member(text, text, text, text) TO relay_api;
GRANT EXECUTE ON FUNCTION relay_undo_org_member_removal(text, text, text, text) TO relay_api;
