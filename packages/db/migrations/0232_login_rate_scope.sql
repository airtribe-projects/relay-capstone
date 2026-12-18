-- Up Migration
-- Sign-in attempts per client address (REQ-724, D-3591): rate_limit_buckets also counts local
-- sign-in tries from one address (`login_ip`, IPv6 as its /64), which caps credential stuffing
-- across many accounts and decides when sign-in asks for the bot check. Like 0133 and 0167, the
-- check is dropped and a strict superset added in one transaction; the table is UNLOGGED and holds
-- only live windows, so rechecking it takes a moment.
SET lock_timeout = '5s';

ALTER TABLE rate_limit_buckets DROP CONSTRAINT rate_limit_buckets_scope_check;
ALTER TABLE rate_limit_buckets ADD CONSTRAINT rate_limit_buckets_scope_check
  CHECK (scope IN ('hook_ip', 'hook_workflow', 'api_key', 'session', 'org', 'signup_ip', 'signup_net', 'login_ip'));
