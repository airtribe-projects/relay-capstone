// @vitest-environment jsdom
import '../support/dom.js';
import { screen, within } from '@testing-library/react';
import type { FailureStats, RunList, Stats } from '@relay/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { savePreference } from '../../src/app/settings.js';
import { axeViolations } from '../support/axe.js';
import { json, type Recorded, type Responder } from '../support/fake-api.js';
import { runOf, summaryFor, summaryOf } from '../support/fixtures.js';
import { renderSignedIn, TEST_SESSION } from '../support/render.js';

const failed = runOf('wf_runaway', {
  run_id: 'run_f1',
  status: 'failed',
  error: { code: 'step_cap_exceeded', message: 'cap', node_id: 'n1' },
});
const list = (): RunList => ({ runs: [summaryOf(failed)], next_cursor: null });
const stats: FailureStats = {
  from: '2026-11-29T10:00:00.000Z',
  to: '2026-11-30T10:00:00.000Z',
  groups: [
    {
      error_code: 'upstream_http',
      runs: 4,
      routed: 1,
      last_failed_at: '2026-11-30T09:00:00.000Z',
      workflow_ids: ['wf_expense_approval', 'wf_slow_fulfillment'],
      recent_run_ids: ['run_u4', 'run_u3', 'run_u2', 'run_u1'],
    },
    {
      error_code: 'vendor_quota_custom',
      runs: 2,
      routed: 0,
      last_failed_at: '2026-11-30T08:30:00.000Z',
      workflow_ids: Array.from({ length: 10 }, (_, i) => `wf_${String(i)}`),
      recent_run_ids: ['run_v2', 'run_v1'],
    },
    {
      error_code: null,
      runs: 1,
      routed: 0,
      last_failed_at: '2026-11-30T08:00:00.000Z',
      workflow_ids: ['wf_runaway'],
      recent_run_ids: ['run_x1'],
    },
  ],
};

const NOW = new Date('2026-11-30T10:00:00.000Z');
const FROM_24H = '2026-11-29T10:00:00.000Z';
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  localStorage.clear();
  delete document.documentElement.dataset.view;
});

const flag = (name: string, value: boolean) => ({
  name,
  value,
  source: 'env',
  graded: 'forced_off',
  description: name,
});

const enc = encodeURIComponent;
const FROM = enc(FROM_24H);
const counts: Stats = {
  from: FROM_24H,
  to: NOW.toISOString(),
  bucket: 'hour',
  runs: {
    total: 1,
    by_status: {
      queued: 0,
      running: 0,
      waiting_approval: 0,
      succeeded: 0,
      failed: 1,
      cancelled: 0,
    },
    by_trigger: { manual: 0, webhook: 1 },
  },
  success_rate: 0,
  duration_ms: { p50: 1_000, p95: 1_000 },
  ai_tokens_used: 0,
  approvals_pending: 0,
  series: [],
};

/** Every runs-list read these tests make, answered with the one failed run. */
const RUN_PATHS = [
  '/runs?status=failed',
  `/runs?status=failed&createdFrom=${FROM}`,
  `/runs?status=failed&trigger=webhook&createdFrom=${FROM}`,
  `/runs?status=failed&createdFrom=${FROM}&idPrefix=run_f`,
  `/runs?status=failed&createdFrom=${FROM}&retrying=true`,
  `/runs?status=failed%2Ccancelled&createdFrom=${FROM}`,
];

function routes(
  opts: { routing?: boolean; failures?: Responder; role?: 'viewer' } = {},
): Record<string, Responder> {
  const out: Record<string, Responder> = {
    'GET /ops/flags': () =>
      json(200, {
        profile: 'production',
        flags: [flag('RELAY_FAILURE_ROUTING', opts.routing ?? true), flag('RELAY_RECOVERY', true)],
      }),
    [`GET /stats?from=${FROM}`]: () => json(200, counts),
    [`GET /stats/failures?from=${FROM}`]: opts.failures ?? (() => json(200, stats)),
    'GET /workflows': () => json(200, [summaryFor('wf_expense_approval')]),
  };
  for (const path of RUN_PATHS) out[`GET ${path}`] = () => json(200, list());
  if (opts.role !== undefined) {
    out['GET /auth/session'] = () => json(200, { ...TEST_SESSION, workspace_role: opts.role });
  }
  return out;
}
const failureCalls = (calls: Recorded[]) =>
  calls.filter((c) => c.path.startsWith('/stats/failures')).map((c) => c.path);
function nth(list: readonly HTMLElement[], i: number): HTMLElement {
  const el = list[i];
  if (el === undefined) throw new Error(`no item ${String(i)}`);
  return el;
}
const REGION = 'Failed runs by error, last 24 hours';
/** The cell of `row` under the column headed `name`, so a column move can't pass silently. */
function cellUnder(table: HTMLElement, row: HTMLElement, name: string): HTMLElement {
  const heads = within(table).getAllByRole('columnheader');
  const i = heads.findIndex((h) => h.textContent === name);
  const cell = row.children[i];
  if (i < 0 || !(cell instanceof HTMLElement)) throw new Error(`no column ${name}`);
  return cell;
}

describe('runs list failures by error', () => {
  it('REQ-238: with only Failed and a range picked, failed runs group by error in the api order, for that window', async () => {
    const { calls } = renderSignedIn({
      hash: '#/runs?status=failed&range=24h',
      routes: routes(),
    });
    const section = await screen.findByRole('region', { name: REGION });
    expect(section).toHaveTextContent(/Grouped by when each run failed/);
    expect(section.querySelector('[data-failure-total]')).toHaveTextContent(
      '7 failed runs in 3 groups',
    );
    const groups = within(section).getAllByRole('row').slice(1);
    expect(groups.map((g) => cellUnder(section, g, 'Runs').textContent)).toEqual(['4', '2', '1']);
    const [known, unknown, none] = [nth(groups, 0), nth(groups, 1), nth(groups, 2)];
    expect(unknown).toHaveTextContent('vendor_quota_custom');
    expect(none).toHaveTextContent('No error code recorded');
    expect(within(known).getByText('upstream_http')).toBeVisible();
    // Names come from the workflows list; an id it lacks stays as the id.
    const refund = summaryFor('wf_expense_approval').name;
    expect(await within(known).findByRole('link', { name: refund })).toHaveAttribute(
      'href',
      '#/workflows/wf_expense_approval',
    );
    expect(within(known).getByRole('link', { name: 'wf_slow_fulfillment' })).toBeVisible();
    expect(known).toHaveTextContent('1 handled run, 3 dead letters');
    const recover = within(known).getByRole('link', { name: /^Recover the newest run, / });
    expect(recover).toHaveAttribute('href', '#/runs/run_u4');
    expect(recover).toHaveTextContent(/^Recover/);
    expect(unknown).toHaveTextContent('(the first 10; there may be more)');
    expect(known).not.toHaveTextContent('there may be more');
    expect(cellUnder(section, none, 'On failure')).toHaveTextContent(/^1 dead letter$/);
    expect(within(known).getByRole('rowheader')).toHaveTextContent(/^upstream_http \S/);
    expect(section).toHaveTextContent(/Anything the run already sent is carried over/);
    expect(failureCalls(calls)).toEqual([`/stats/failures?from=${FROM}`]);
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('REQ-238: without a range nothing is asked, since the api would answer only the last 24 hours', async () => {
    const { calls } = renderSignedIn({ hash: '#/runs?status=failed', routes: routes() });
    await screen.findByRole('table');
    await screen.findByText(/Counts need a time range/);
    expect(screen.queryByRole('region', { name: /^Failed runs by error/ })).toBeNull();
    expect(failureCalls(calls)).toEqual([]);
  });

  it.each([
    ['a trigger', 'trigger=webhook'],
    ['an id prefix', 'q=run_f'],
    ['retrying runs', 'retrying=1'],
    ['a second status', 'status=failed,cancelled'],
  ])('REQ-238: with %s picked as well, nothing is asked', async (_name, extra) => {
    const { calls } = renderSignedIn({
      // A repeated name keeps its first value, so the second-status case replaces status=failed.
      hash: `#/runs?${extra.startsWith('status=') ? '' : 'status=failed&'}range=24h&${extra}`,
      routes: routes(),
    });
    await screen.findByRole('table');
    expect(screen.queryByRole('region', { name: REGION })).toBeNull();
    expect(failureCalls(calls)).toEqual([]);
  });

  it('REQ-238: with failure routing off nothing is asked', async () => {
    const { calls } = renderSignedIn({
      hash: '#/runs?status=failed&range=24h',
      routes: routes({ routing: false }),
    });
    await screen.findByRole('table');
    expect(screen.queryByRole('region', { name: REGION })).toBeNull();
    expect(failureCalls(calls)).toEqual([]);
  });

  it('REQ-238: a viewer in the Simple view gets plain words and opens the run instead of Recover', async () => {
    savePreference('view', 'simple');
    renderSignedIn({ hash: '#/runs?status=failed&range=24h', routes: routes({ role: 'viewer' }) });
    const section = await screen.findByRole('region', { name: REGION });
    const groups = within(section).getAllByRole('row').slice(1);
    const [known, unknown] = [nth(groups, 0), nth(groups, 1)];
    expect(within(section).getByRole('columnheader', { name: 'Follow-up' })).toBeVisible();
    expect(known).toHaveTextContent('Ran for 1 run');
    expect(known).not.toHaveTextContent(/dead letter|on-failure|upstream_http/);
    expect(within(known).queryByRole('link', { name: /^Recover/ })).toBeNull();
    expect(within(known).getByRole('link', { name: /^Open the newest run, / })).toHaveAttribute(
      'href',
      '#/runs/run_u4',
    );
    expect(unknown).toHaveTextContent('vendor_quota_custom');
    expect(cellUnder(section, unknown, 'Follow-up')).toHaveTextContent(/^None$/);
    expect(section).not.toHaveTextContent(/carried over/);
  });

  it('REQ-238: with the workflows list failing, each group still names its workflows by id', async () => {
    const r = routes();
    r['GET /workflows'] = () => json(500, { error: { code: 'internal_error', message: 'Broke' } });
    renderSignedIn({ hash: '#/runs?status=failed&range=24h', routes: r });
    const section = await screen.findByRole('region', { name: REGION });
    const known = nth(within(section).getAllByRole('row').slice(1), 0);
    expect(within(known).getByRole('link', { name: 'wf_expense_approval' })).toHaveAttribute(
      'href',
      '#/workflows/wf_expense_approval',
    );
  });

  it('REQ-238: at the api’s group limit the bar counts only the groups shown and says more may exist', async () => {
    const full: FailureStats = {
      ...stats,
      groups: Array.from({ length: 100 }, (_, i) => ({
        error_code: `code_${String(i)}`,
        runs: 1,
        routed: 0,
        last_failed_at: '2026-11-30T08:00:00.000Z',
        workflow_ids: ['wf_runaway'],
        recent_run_ids: [`run_c${String(i)}`],
      })),
    };
    renderSignedIn({
      hash: '#/runs?status=failed&range=24h',
      routes: routes({ failures: () => json(200, full) }),
    });
    const section = await screen.findByRole('region', { name: REGION });
    expect(section.querySelector('[data-failure-total]')).toHaveTextContent(
      '100 failed runs in the first 100 groups; more groups may exist',
    );
  });

  it('REQ-238: a failed read shows its error with Try again in place of the groups', async () => {
    renderSignedIn({
      hash: '#/runs?status=failed&range=24h',
      routes: routes({
        failures: () => json(500, { error: { code: 'internal_error', message: 'Broke' } }),
      }),
    });
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('button', { name: 'Try again' })).toBeVisible();
    expect(screen.queryByRole('region', { name: REGION })).toBeNull();
  });
});
