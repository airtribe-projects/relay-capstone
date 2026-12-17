-- Up Migration
-- A count that needs the assignee, with no expiry, must be reachable by the named and backup
-- approvers alone, each counted once (REQ-488, #1604). 0088 accepted any backup list, so a
-- backup who was also the only named approver let a 2-of gate wait forever when the input named
-- nobody new: votes count once per person. Versions are append-only, so NOT VALID checks every
-- new version without rescanning the table or refusing a version already stored.
SET lock_timeout = '5s';

-- A CHECK can't hold a subquery, as in 0076; it reads no table and stays executable by PUBLIC.
CREATE FUNCTION relay_text_array_distinct_count(a text[]) RETURNS integer
  LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  SET search_path = pg_catalog
  AS $$ SELECT count(DISTINCT c)::integer FROM unnest(a) AS c $$;

ALTER TABLE approval_policies
  ADD CONSTRAINT approval_policies_assignee_voters_reach
    CHECK (assignee_input_path IS NULL OR required_approvals <= cardinality(approver_user_ids)
           OR expires_after_seconds IS NOT NULL
           OR relay_text_array_distinct_count(approver_user_ids || escalation_user_ids)
              >= required_approvals) NOT VALID;
