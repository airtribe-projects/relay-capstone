-- Up Migration
-- An org can stop asking its members to set up two-step sign-in (REQ-725, D-3235). On by
-- default, so every org keeps D-V3-6's rule: a password account that shares an org sets TOTP up
-- before it acts. An org that turns it off, such as the hosted trial's shared reviewer org, no
-- longer counts for that rule; any other shared org the user is in still does. The
-- require_totp_for_admins runtime setting is checked apart from this and is unchanged. A
-- constant default adds the column without rewriting the table.
SET lock_timeout = '5s';

ALTER TABLE organizations ADD COLUMN require_member_totp boolean NOT NULL DEFAULT true;

DO $$
BEGIN
  -- Same shape and grants as 0145's; only orgs that ask for two-step count now.
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION relay_user_in_shared_org(p_user_id text) RETURNS boolean
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
      WITH mine AS (
        SELECT m.org_id FROM org_memberships m
          JOIN organizations o ON o.id = m.org_id
         WHERE m.user_id = p_user_id AND o.require_member_totp
        UNION
        SELECT w.org_id FROM workspace_memberships wm
          JOIN workspaces w ON w.id = wm.workspace_id
          JOIN organizations o ON o.id = w.org_id
         WHERE wm.user_id = p_user_id AND o.require_member_totp
      )
      SELECT EXISTS (
        SELECT 1 FROM org_memberships m
         WHERE m.org_id IN (SELECT org_id FROM mine) AND m.user_id <> p_user_id
      ) OR EXISTS (
        SELECT 1 FROM workspace_memberships wm
          JOIN workspaces w ON w.id = wm.workspace_id
         WHERE w.org_id IN (SELECT org_id FROM mine) AND wm.user_id <> p_user_id
      )
    $body$
  $f$, current_schema());
END
$$;
