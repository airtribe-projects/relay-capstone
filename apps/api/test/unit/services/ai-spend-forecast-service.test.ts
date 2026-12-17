import { describe, expect, it } from 'vitest';
import type { AiBudget, AiBudgetRepository, StatsRepository, UnitOfWork } from '@relay/db';
import { createAiSpendForecastService } from '../../../src/services/ai-spend-forecast-service.js';

type Repos = {
  readonly stats: Pick<StatsRepository, 'aiSpendDays'>;
  readonly aiBudgets: Pick<AiBudgetRepository, 'list' | 'lock'>;
};

const NOW = new Date('2026-12-17T12:00:00Z');

describe('AI spend forecast budgets', () => {
  it('REQ-429: a budget created after the spend read is not reported with the spend it missed', async () => {
    // wf_busy spent 10000 today but fell outside the read's dearest workflows: it had no budget
    // yet. An admin then budgets it while the forecast runs, unless budget changes are held off.
    let locked = false;
    let budgeted = false;
    const late: AiBudget = {
      scope: 'workflow',
      workflowId: 'wf_busy',
      limitMicros: '5000',
      updatedAt: NOW,
      updatedBy: null,
      spentMicros: '10000',
    };
    const repos: Repos = {
      stats: {
        aiSpendDays: () => {
          if (!locked) budgeted = true;
          return Promise.resolve({
            firstDay: '2026-12-01',
            total: [{ day: '2026-12-17', costMicros: '10000' }],
            workflows: [],
            models: [],
          });
        },
      },
      aiBudgets: {
        lock: () => {
          locked = true;
          return Promise.resolve();
        },
        list: () => Promise.resolve(budgeted ? [late] : []),
      },
    };
    const uow: UnitOfWork<Repos> = { transaction: (fn) => fn(repos) };
    const res = await createAiSpendForecastService({ uow, now: () => NOW }).forecast();
    if (!res.ok) throw new Error(res.error.message);
    expect(res.value.budgets.filter((b) => b.spentMicros === 0n)).toEqual([]);
  });
});
