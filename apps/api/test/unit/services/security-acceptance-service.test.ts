import { describe, expect, it } from 'vitest';
import type { NewSecurityAcceptance, SecurityAcceptance } from '@relay/db';
import { demoTokenFinding } from '../../../src/lib/security-posture.js';
import { ok } from '../../../src/services/result.js';
import {
  createSecurityAcceptanceService,
  type SecurityAcceptanceRepositories,
} from '../../../src/services/security-acceptance-service.js';

const T0 = Date.parse('2026-12-05T12:00:00Z');

describe('accepting a security risk (REQ-602)', () => {
  it('REQ-602: an acceptance is weighed at a time no earlier than the posture read that raised the warning', async () => {
    let clock = T0;
    const seen: NewSecurityAcceptance[] = [];
    const unused = (): never => {
      throw new Error('not expected in this test');
    };
    const repos: SecurityAcceptanceRepositories = {
      acceptances: {
        list: unused,
        revoke: unused,
        accept: (f: NewSecurityAcceptance) => {
          seen.push(f);
          const row: SecurityAcceptance = {
            id: f.id,
            code: f.code,
            subject: f.subject,
            reason: f.reason,
            reviewAt: f.reviewAt,
            acceptedBy: f.acceptedBy,
            acceptedAt: f.at,
          };
          return Promise.resolve({ kind: 'accepted' as const, acceptance: row, replaced: [] });
        },
      },
      audit: { append: () => Promise.resolve() },
    };
    const svc = createSecurityAcceptanceService({
      uow: { transaction: (fn) => fn(repos) },
      // A slow read: an acceptance can lapse while it runs, and the read then shows the warning.
      posture: {
        read: () => {
          clock = T0 + 5_000;
          return Promise.resolve(
            ok({
              at: new Date(clock),
              warnings: [{ ...demoTokenFinding(), acceptance: null }],
              risks: [],
              truncated: false,
              securityEvents: [],
              auditHighlights: [],
            }),
          );
        },
      },
      now: () => new Date(clock),
    });
    const res = await svc.accept(
      {
        code: 'demo_token_accepted',
        target_type: 'platform',
        target_id: null,
        version: null,
        path: null,
        reason: 'demo week',
      },
      { actorType: 'user', actorId: 'u1', channel: 'console', requestId: null, traceId: null },
    );
    expect(res.ok).toBe(true);
    expect(seen.map((f) => f.at.getTime())).toEqual([T0 + 5_000]);
  });
});
