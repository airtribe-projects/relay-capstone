import { describe, expect, it } from 'vitest';
import { Kysely, PostgresDialect } from 'kysely';
import {
  createApprovalPolicyRepository,
  createRepositories,
  DEFAULT_SCOPE,
  type Database,
  type ListedApproval,
  type StoredApprovalAnswer as ApprovalAnswer,
  type StoredApprovalVote as ApprovalVote,
} from '@relay/db';
import {
  createApprovalPolicyService,
  type ApprovalPolicyRepositories,
} from '../../../src/services/approval-policy-service.js';

const gate: ListedApproval = {
  id: 'apr_1',
  runId: 'run_1',
  workflowId: 'wf_a',
  nodeId: 'gate',
  stepSeq: 1,
  message: 'Refund 500?',
  status: 'pending',
  decidedBy: null,
  decidedAt: null,
  createdAt: new Date(0),
  decidedVia: null,
  decidedByUserId: null,
  decidedRole: null,
  comment: null,
};

// Repositories over a pool that never connects: only the reads below are replaced and called.
const db = new Kysely<Database>({
  dialect: new PostgresDialect({ pool: () => Promise.reject(new Error('no database here')) }),
});
const real = createRepositories(db);
const realPolicies = createApprovalPolicyRepository(db, DEFAULT_SCOPE);

describe('approval votes and answers', () => {
  it('REQ-287: a vote and the answer it committed with are read together or not at all', async () => {
    const votes: ApprovalVote[] = [];
    const answers: ApprovalAnswer[] = [];
    let committed = false;
    // Another approver's vote and answer commit just after the first read of this request.
    const commitBetween = () => {
      if (committed) return;
      committed = true;
      votes.push({ userId: 'usr_b', role: 'approver', comment: null, votedAt: new Date(1) });
      answers.push({
        author: 'usr_b',
        decision: 'approved',
        policyVersion: 1,
        answers: { ok: true },
        answeredAt: new Date(1),
      });
    };
    const repos: ApprovalPolicyRepositories = {
      policies: {
        ...realPolicies,
        pinnedFor: () => Promise.resolve(null),
        listVotesAndAnswers: () => {
          const read = { votes: [...votes], answers: [...answers] };
          commitBetween();
          return Promise.resolve(read);
        },
      },
      workflows: real.workflows,
      approvals: { getListed: () => Promise.resolve(gate) },
      audit: real.audit,
    };
    const service = createApprovalPolicyService({ uow: { transaction: (fn) => fn(repos) } });
    const res = await service.votes('apr_1');
    if (!res.ok) throw new Error(res.error.message);
    expect(res.value.votes.map((v) => v.userId)).toEqual(res.value.answers.map((a) => a.author));
  });
});
