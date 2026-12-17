-- The login postgres_exporter uses on each Relay stack's database (REQ-800, D-3333). monitor.sh
-- runs this as the database's owner through psql, with the password in the :pw variable, on
-- every up, so a rotated password in monitor.env takes effect. pg_monitor reads the statistics
-- views and settings and nothing else: no table data, no writes.
SET client_min_messages = warning;
SELECT 'CREATE ROLE relay_monitor LOGIN'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'relay_monitor')
\gexec
ALTER ROLE relay_monitor WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  CONNECTION LIMIT 3 PASSWORD :'pw';
GRANT pg_monitor TO relay_monitor;

-- The read-only login pgweb uses at /pgweb/ (D-3334). pg_read_all_data reads every table, and
-- BYPASSRLS lets it see rows the workspace policies would hide, since an operator browsing jobs
-- and runs needs all of them. It holds no write grant on any table; its transactions are
-- read-only by default and pgweb opens them read-only. That isn't a wall against the person
-- signed in: a role can turn its own default off, change its own password, make temporary tables
-- and large objects, and take advisory locks, which need no grant. Hence the timeouts below, and
-- only the operator gets past Authelia and pgweb's login.
SELECT 'CREATE ROLE relay_browse LOGIN'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'relay_browse')
\gexec
ALTER ROLE relay_browse WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS
  CONNECTION LIMIT 2 PASSWORD :'browse_pw';
ALTER ROLE relay_browse SET default_transaction_read_only = on;
ALTER ROLE relay_browse SET statement_timeout = '30s';
-- A session that sits on a lock it took (an advisory lock needs no grant) ends on its own.
ALTER ROLE relay_browse SET idle_in_transaction_session_timeout = '1min';
ALTER ROLE relay_browse SET idle_session_timeout = '10min';
GRANT pg_read_all_data TO relay_browse;
