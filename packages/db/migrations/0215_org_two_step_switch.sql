-- Up Migration
-- REQ-725 (D-3236). The owner's switch for 0214's organizations.require_member_totp: any member
-- reads it, only an owner changes it, and a change is audited. The api role still writes through
-- owner's functions only; no table grant changes.
SET lock_timeout = '5s';

DO $$
BEGIN
  -- The org's setting for one of its members; NULL for anyone who isn't one.
  EXECUTE format($f$
    CREATE FUNCTION relay_org_member_totp(p_user text, p_org_id text) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
      SELECT o.require_member_totp
        FROM organizations o
        JOIN org_memberships m ON m.org_id = o.id AND m.user_id = p_user
       WHERE o.id = p_org_id
    $body$
  $f$, current_schema());

  -- Sets it for an owner: true when the caller may (changed or not), false for anyone else.
  EXECUTE format($f$
    CREATE FUNCTION relay_set_org_member_totp(p_user text, p_org_id text, p_on boolean)
      RETURNS boolean
      LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
    DECLARE
      v_role text;
      v_was boolean;
      v_audit_workspace text;
    BEGIN
      IF p_on IS NULL THEN
        RAISE EXCEPTION 'require_member_totp must be true or false' USING ERRCODE = '22023';
      END IF;
      -- The order 0201 takes: the caller's users row (where account deletion starts, D-2212),
      -- then their membership, then the org.
      PERFORM 1 FROM users WHERE id = p_user FOR NO KEY UPDATE;
      SELECT role INTO v_role FROM org_memberships
       WHERE user_id = p_user AND org_id = p_org_id FOR SHARE;
      IF v_role IS DISTINCT FROM 'owner' THEN
        RETURN false;
      END IF;
      SELECT require_member_totp INTO v_was FROM organizations
       WHERE id = p_org_id FOR NO KEY UPDATE;
      IF NOT FOUND THEN
        RETURN false;
      END IF;
      -- An unchanged write changes nothing and leaves no audit row.
      IF v_was = p_on THEN
        RETURN true;
      END IF;
      UPDATE organizations SET require_member_totp = p_on WHERE id = p_org_id;
      SELECT id INTO v_audit_workspace FROM workspaces
       WHERE org_id = p_org_id AND archived_at IS NULL ORDER BY created_at, id LIMIT 1;
      IF v_audit_workspace IS NOT NULL THEN
        INSERT INTO audit_events (
          workspace_id, actor_type, actor_id, channel, area, action, target_type, target_id,
          outcome, summary
        ) VALUES (
          v_audit_workspace, 'user', p_user, 'console', 'members', 'org_two_step_changed',
          'organization', p_org_id, 'success',
          jsonb_build_object('require_member_totp', p_on)
        );
      END IF;
      RETURN true;
    END
    $body$
  $f$, current_schema());
END
$$;

REVOKE ALL ON FUNCTION relay_org_member_totp(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION relay_set_org_member_totp(text, text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION relay_org_member_totp(text, text) TO relay_api;
GRANT EXECUTE ON FUNCTION relay_set_org_member_totp(text, text, boolean) TO relay_api;
