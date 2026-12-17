-- Up Migration
-- Org connections (REQ-460 part four, D-3406 to D-3408). An org gets one data key, stored only
-- wrapped by the KEK and bound to the org id, as a workspace's is in workspace_keys (0016, 0176).
-- Its connections mirror the workspace tables of 0055, 0061 and later: a row plus immutable
-- versions whose credentials are sealed under the org key, or borrowed from an earlier version of
-- the same type. Only the static types are offered at this scope. Three new tables, so nothing
-- existing is locked beyond the foreign keys' references to organizations.
SET lock_timeout = '5s';

CREATE TABLE org_keys (
  org_id       text PRIMARY KEY REFERENCES organizations (id),
  kek_id       text NOT NULL CHECK (kek_id ~ '^[0-9a-f]{16}$'),
  wrapped_key  bytea NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  rewrapped_at timestamptz,
  shredded_at  timestamptz,
  -- Live (a wrap, no shred time) or shredded (no wrap, a shred time), as workspace_keys.
  CONSTRAINT org_keys_live_or_shredded
    CHECK ((shredded_at IS NULL) = (octet_length(wrapped_key) > 0))
);

CREATE TABLE org_connections (
  org_id          text NOT NULL REFERENCES org_keys (org_id),
  name            text NOT NULL CHECK (name ~ '^[A-Za-z][A-Za-z0-9_]{0,63}$'),
  type            text NOT NULL CHECK (type IN ('bearer', 'api_key', 'basic', 'hmac')),
  status          text NOT NULL DEFAULT 'unchecked'
                    CHECK (status IN ('unchecked', 'ok', 'failing', 'disabled')),
  current_version integer NOT NULL CHECK (current_version >= 1),
  last_checked_at timestamptz,
  last_error      text CHECK (char_length(last_error) <= 500),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT org_connections_pkey PRIMARY KEY (org_id, name)
);

CREATE TABLE org_connection_versions (
  org_id          text NOT NULL,
  name            text NOT NULL,
  version         integer NOT NULL CHECK (version >= 1),
  type            text NOT NULL CHECK (type IN ('bearer', 'api_key', 'basic', 'hmac')),
  config          jsonb NOT NULL CHECK (jsonb_typeof(config) = 'object'),
  allowed_origins text[] NOT NULL
                    CHECK (cardinality(allowed_origins) BETWEEN 1 AND 20
                      AND array_position(allowed_origins, NULL) IS NULL),
  idempotency     text NOT NULL DEFAULT 'unknown'
                    CHECK (idempotency IN ('honoured', 'not_honoured', 'unknown')),
  secrets_from    integer NOT NULL,
  ciphertext      bytea,
  sealed          boolean GENERATED ALWAYS AS (ciphertext IS NOT NULL) STORED,
  borrows_sealed  boolean GENERATED ALWAYS AS (true) STORED,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT org_connection_versions_pkey PRIMARY KEY (org_id, name, version),
  CONSTRAINT org_connection_versions_connection_fkey FOREIGN KEY (org_id, name)
    REFERENCES org_connections (org_id, name),
  CONSTRAINT org_connection_versions_typed_key UNIQUE (org_id, name, version, type),
  CONSTRAINT org_connection_versions_sealed_key UNIQUE (org_id, name, version, type, sealed),
  CONSTRAINT org_connection_versions_sealed_iff_own
    CHECK ((ciphertext IS NOT NULL) = (secrets_from = version)),
  CONSTRAINT org_connection_versions_secrets_earlier CHECK (secrets_from <= version),
  -- Credentials come from a version of the same type that sealed them itself (D-1270).
  CONSTRAINT org_connection_versions_secrets_from_fkey
    FOREIGN KEY (org_id, name, secrets_from, type, borrows_sealed)
    REFERENCES org_connection_versions (org_id, name, version, type, sealed)
);

-- Deferred so the row and its first version go in within one transaction, in either order.
ALTER TABLE org_connections
  ADD CONSTRAINT org_connections_current_fkey
    FOREIGN KEY (org_id, name, current_version, type)
    REFERENCES org_connection_versions (org_id, name, version, type)
    DEFERRABLE INITIALLY DEFERRED;

-- The worker can't read workspaces, so its policies learn the org of the workspace its
-- transaction names through this owner's function, and nothing else; null when none is set.
DO $$
BEGIN
  EXECUTE format($f$
    CREATE FUNCTION relay_transaction_org_id()
      RETURNS text
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
      SELECT org_id FROM workspaces WHERE id = current_setting('relay.workspace_id', true)
    $body$
  $f$, current_schema());
END
$$;
REVOKE ALL ON FUNCTION relay_transaction_org_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION relay_transaction_org_id() TO relay_worker;

-- The api makes and rewraps its org's key, never shreds it; it adds versions and moves a
-- connection's pointer and state; a stored version is never rewritten and nothing is deleted.
GRANT SELECT, INSERT ON org_keys, org_connections, org_connection_versions TO relay_api;
GRANT UPDATE (kek_id, wrapped_key, rewrapped_at) ON org_keys TO relay_api;
GRANT UPDATE (type, status, current_version, last_checked_at, last_error, updated_at)
  ON org_connections TO relay_api;
-- The worker reads a pinned org version, its connection's status and the org key at step time.
GRANT SELECT ON org_keys, org_connections, org_connection_versions TO relay_worker;

-- The api sees only the org that owns its transaction's workspace (REQ-450, as org_settings);
-- the worker only that org too, and only when its transaction names a workspace.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['org_keys', 'org_connections', 'org_connection_versions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR ALL TO relay_api USING (true) WITH CHECK (true)',
      t || '_api', t);
    EXECUTE format(
      $f$CREATE POLICY %I ON %I AS RESTRICTIVE FOR ALL TO relay_api
           USING (org_id IN (SELECT org_id FROM workspaces
                              WHERE id = current_setting('relay.workspace_id', true)))
           WITH CHECK (org_id IN (SELECT org_id FROM workspaces
                                   WHERE id = current_setting('relay.workspace_id', true)))$f$,
      t || '_api_workspace', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR SELECT TO relay_worker USING (true)', t || '_worker', t);
    EXECUTE format(
      $f$CREATE POLICY %I ON %I AS RESTRICTIVE FOR ALL TO relay_worker
           USING (org_id = (SELECT relay_transaction_org_id()))
           WITH CHECK (org_id = (SELECT relay_transaction_org_id()))$f$,
      t || '_worker_workspace', t);
  END LOOP;
END
$$;
