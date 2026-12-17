-- Up Migration
-- REQ-209. relay_approvals_pending counts the whole database, but the api's role sees one
-- workspace's approvals at a time; this owner's function returns the count and nothing else, as
-- 0168's org count does. It reads without locking.
SET lock_timeout = '5s';

DO $$
BEGIN
  EXECUTE format($f$
    CREATE FUNCTION relay_approvals_pending() RETURNS bigint
      LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, %I, pg_temp
    AS $body$
      SELECT count(*) FROM approvals WHERE status = 'pending'
    $body$
  $f$, current_schema());
END
$$;
REVOKE ALL ON FUNCTION relay_approvals_pending() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION relay_approvals_pending() TO relay_api;
