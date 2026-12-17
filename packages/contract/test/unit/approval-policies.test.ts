import { describe, expect, it } from 'vitest';
import { PutApprovalPolicyRequest } from '../../src/approval-policies.js';

const put = (extra: Record<string, unknown>) =>
  PutApprovalPolicyRequest.safeParse({
    version: 0,
    required_approvals: 2,
    approver_user_ids: ['usr_a'],
    assignee_input_path: 'manager',
    ...extra,
  });

describe('approval policy write (REQ-488)', () => {
  it('REQ-488: with no expiry, a count that needs the assignee needs enough distinct backups to reach it without them', () => {
    const escalate = (users: string[]) => ({
      escalate_after_seconds: 600,
      escalation_user_ids: users,
    });
    // Escalating to the one named approver adds no second voter, so the gate could never pass.
    const same = put(escalate(['usr_a']));
    expect(same.success).toBe(false);
    expect(same.error?.issues.map((i) => i.path.join('.'))).toEqual(['required_approvals']);
    expect(put(escalate(['usr_b'])).success).toBe(true);
    expect(put(escalate(['usr_a', 'usr_b'])).success).toBe(true);
    // With an expiry the gate still ends, so the overlap stays allowed.
    expect(put({ ...escalate(['usr_a']), expires_after_seconds: 3_600 }).success).toBe(true);
  });
});
