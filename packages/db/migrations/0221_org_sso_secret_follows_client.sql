-- Up Migration
-- REQ-736. Keeping the stored client secret now also needs the same issuer and client id: the
-- secret was issued by that provider for that client, and a sign-in would otherwise send it to
-- whatever issuer the owner names next. As 0187's otherwise; locks as 0163: the caller's users
-- row, their org_memberships row, then the org_sso row.
SET lock_timeout = '5s';

DO $$
BEGIN
  EXECUTE format($f$
    CREATE OR REPLACE FUNCTION relay_put_org_sso(
      p_user text, p_org_id text, p_issuer text, p_client_id text, p_secret bytea,
      p_kek text, p_join_role text, p_mfa text
    ) RETURNS text
      LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
    BEGIN
      IF relay_org_role_locked(p_user, p_org_id) IS DISTINCT FROM 'owner' THEN
        RETURN 'denied';
      END IF;
      IF p_secret IS NULL THEN
        UPDATE org_sso
           SET join_role = p_join_role, mfa = p_mfa, updated_at = now(), updated_by = p_user
         WHERE org_id = p_org_id AND protocol = 'oidc'
           AND issuer = p_issuer AND client_id = p_client_id;
        RETURN CASE WHEN FOUND THEN 'done' ELSE 'secret_required' END;
      END IF;
      INSERT INTO org_sso (org_id, protocol, issuer, client_id, client_secret_sealed,
                           client_secret_kek, join_role, mfa, updated_by)
      VALUES (p_org_id, 'oidc', p_issuer, p_client_id, p_secret, p_kek, p_join_role, p_mfa, p_user)
      ON CONFLICT (org_id) DO UPDATE
        SET protocol = 'oidc', issuer = EXCLUDED.issuer, client_id = EXCLUDED.client_id,
            client_secret_sealed = EXCLUDED.client_secret_sealed,
            client_secret_kek = EXCLUDED.client_secret_kek, saml_entry_point = NULL,
            saml_idp_issuer = NULL, saml_idp_certs = NULL, join_role = EXCLUDED.join_role,
            mfa = EXCLUDED.mfa, updated_at = now(), updated_by = p_user;
      RETURN 'done';
    END
    $body$
  $f$, current_schema());
END
$$;
REVOKE ALL ON FUNCTION relay_put_org_sso(text, text, text, text, bytea, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION relay_put_org_sso(text, text, text, text, bytea, text, text, text) TO relay_api;
