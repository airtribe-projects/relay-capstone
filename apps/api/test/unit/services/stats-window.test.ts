import { describe, expect, it } from 'vitest';
import type { StatsRepository } from '@relay/db';
import { createStatsService } from '../../../src/services/stats-service.js';

const unused = (): never => {
  throw new Error('the window is refused before any read');
};

const stats: StatsRepository = {
  runStats: unused,
  workflowStats: unused,
  failureGroups: unused,
  aiSpend: unused,
  aiSpendBreakdown: unused,
  aiSpendDays: unused,
};

describe('stats window defaults', () => {
  it('REQ-226: a defaulted from that would fall in year 0 is an invalid request, not a failed read', async () => {
    const service = createStatsService({
      uow: { transaction: (fn) => fn({ stats }) },
      maxWindowDays: 31,
    });
    const res = await service.get({ to: '0001-01-01T00:00:00Z', bucket: 'hour' });
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.error.code).toBe('invalid_request');
  });
});
