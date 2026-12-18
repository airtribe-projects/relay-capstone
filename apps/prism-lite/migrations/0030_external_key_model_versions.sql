-- Up Migration
-- REQ-423: a provider connection can serve a model named with an @ version (`chat@v1`), so a key's
-- route may name one too. Only the route pattern changes from 0022's definition; replacing the
-- function keeps its owner and the EXECUTE grant the gateway login holds.
SET LOCAL lock_timeout = '5s';

-- The gateway login gets no write on prism.keys: these two functions are its only way to add an
-- external key or revoke one, so it can't make a key of another origin, change a hash, routes or
-- limits, or bring a revoked key back. They hold the api's own bounds and the limit of 20 active
-- keys, under the per-workspace lock.
CREATE OR REPLACE FUNCTION prism.mint_external_key(
  p_key_id text,
  p_key_hash text,
  p_workspace_id text,
  p_label text,
  p_routes text[],
  p_rpm_limit integer,
  p_monthly_budget_micros bigint
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, pg_temp
SET lock_timeout = '5s'
AS $$
BEGIN
  -- Under REPEATABLE READ the count below would read a snapshot taken before the lock.
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'mint_external_key needs READ COMMITTED' USING ERRCODE = '25001';
  END IF;
  IF p_key_id IS NULL
    OR p_key_id !~ '^ext_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    RAISE EXCEPTION 'invalid external key id' USING ERRCODE = '22023';
  END IF;
  IF p_key_hash IS NULL OR p_key_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'invalid key hash' USING ERRCODE = '22023';
  END IF;
  IF p_workspace_id IS NULL OR p_workspace_id !~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$' THEN
    RAISE EXCEPTION 'invalid workspace id' USING ERRCODE = '22023';
  END IF;
  IF p_label IS NULL OR char_length(p_label) NOT BETWEEN 1 AND 100 OR p_label <> btrim(p_label) THEN
    RAISE EXCEPTION 'invalid label' USING ERRCODE = '22023';
  END IF;
  IF p_routes IS NULL OR cardinality(p_routes) NOT BETWEEN 1 AND 20
    OR array_ndims(p_routes) <> 1
    OR EXISTS (
      SELECT 1 FROM unnest(p_routes) AS r(route)
      WHERE route IS NULL
        OR route !~ '^[A-Za-z0-9][A-Za-z0-9._:-]{0,99}/[A-Za-z0-9][A-Za-z0-9._:/@-]{0,199}$'
    )
    OR (SELECT count(DISTINCT route) FROM unnest(p_routes) AS r(route)) <> cardinality(p_routes)
  THEN
    RAISE EXCEPTION 'invalid routes' USING ERRCODE = '22023';
  END IF;
  IF p_rpm_limit IS NULL OR p_rpm_limit NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION 'invalid rpm limit' USING ERRCODE = '22023';
  END IF;
  IF p_monthly_budget_micros IS NULL
    OR p_monthly_budget_micros NOT BETWEEN 0 AND 1000000000000 THEN
    RAISE EXCEPTION 'invalid monthly budget' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('prism.keys:' || p_workspace_id, 0));
  IF (
    SELECT count(*) FROM prism.keys
    WHERE origin = 'external' AND workspace_id = p_workspace_id AND revoked_at IS NULL
  ) >= 20 THEN
    RETURN false;
  END IF;
  INSERT INTO prism.keys (
    id, key_hash, enabled, allowed_models, rpm_limit, monthly_budget_micros,
    origin, workspace_id, label
  )
  VALUES (
    p_key_id, p_key_hash, true, p_routes, p_rpm_limit, p_monthly_budget_micros,
    'external', p_workspace_id, p_label
  );
  RETURN true;
END
$$;
