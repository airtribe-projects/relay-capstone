// @vitest-environment jsdom
import '../support/dom.js';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Approval, ApprovalPage, RunList, Stats } from '@relay/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations } from '../support/axe.js';
import { apiError, json, type Recorded, type Responder } from '../support/fake-api.js';
import { runOf, summaryOf } from '../support/fixtures.js';
import { renderConsole, renderSignedIn, TEST_SESSION } from '../support/render.js';

const NOW = new Date('2026-12-01T12:30:00.000Z');
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

const WF = 'wf_expense_approval';
// 24 hourly buckets ending with the one holding now: 13:00 yesterday to 12:00 today, UTC.
const FROM_24H = '2026-11-30T13:00:00.000Z';
const FROM_7D = '2026-11-25T00:00:00.000Z';
const enc = encodeURIComponent;
const STATS_24H = `/stats?from=${enc(FROM_24H)}&bucket=hour`;
const STATS_7D = `/stats?from=${enc(FROM_7D)}&bucket=day`;
const RECENT = '/runs';
const ATTENTION_24H = `/runs?status=failed%2Ccancelled&createdFrom=${enc(FROM_24H)}`;
const PENDING = '/approvals?status=pending&limit=50';

const zero = {
  queued: 0,
  running: 0,
  waiting_approval: 0,
  succeeded: 0,
  failed: 0,
  cancelled: 0,
};

function stats(over: Partial<Stats> = {}): Stats {
  return {
    from: FROM_24H,
    to: NOW.toISOString(),
    bucket: 'hour',
    runs: {
      total: 1234,
      by_status: { ...zero, succeeded: 1000, failed: 30, cancelled: 4, running: 200 },
      by_trigger: { manual: 34, webhook: 1200 },
    },
    success_rate: 1000 / 1034,
    duration_ms: { p50: 1500, p95: 42_000 },
    ai_tokens_used: 98_765,
    approvals_pending: 3,
    series: [
      { start: '2026-11-30T13:00:00.000Z', by_status: { ...zero, succeeded: 8, failed: 2 } },
      { start: '2026-12-01T12:00:00.000Z', by_status: { ...zero, running: 3, cancelled: 1 } },
    ],
    ...over,
  };
}

function approval(id: string, createdAt: string): Approval {
  return {
    id,
    run_id: `run_${id}`,
    workflow_id: WF,
    node_id: 'finance_gate',
    step_seq: 2,
    message: `Expense needs approval (${id})`,
    status: 'pending',
    decided_by: null,
    decided_at: null,
    created_at: createdAt,
  };
}

const runs = (list: RunList['runs']): RunList => ({ runs: list, next_cursor: null });
const approvals = (list: Approval[]): ApprovalPage => ({ approvals: list, next_cursor: null });

function recentRuns(count: number): RunList['runs'] {
  return Array.from({ length: count }, (_, i) =>
    summaryOf(
      runOf(WF, {
        run_id: `run_recent_${String(i)}`,
        status: 'succeeded',
        created_at: new Date(NOW.getTime() - (i + 1) * 60_000).toISOString(),
      }),
    ),
  );
}

const failedRun = summaryOf(
  runOf(WF, {
    run_id: 'run_failed_1',
    status: 'failed',
    error: { code: 'step_failed', message: 'HTTP 502 from the ledger' },
    created_at: '2026-12-01T11:00:00.000Z',
  }),
);

function routes(over: Record<string, Responder> = {}): Record<string, Responder> {
  return {
    // The range-bound attention list; production's acknowledged list is overview-acknowledge.test.
    'GET /ops/flags': () => json(200, { profile: 'graded', flags: [] }),
    [`GET ${STATS_24H}`]: () => json(200, stats()),
    [`GET ${RECENT}`]: () => json(200, runs(recentRuns(12))),
    [`GET ${ATTENTION_24H}`]: () => json(200, runs([failedRun])),
    [`GET ${PENDING}`]: () =>
      json(
        200,
        approvals([
          approval('apr_old', '2026-11-30T09:00:00.000Z'),
          approval('apr_new', '2026-12-01T10:00:00.000Z'),
        ]),
      ),
    ...over,
  };
}

const asRole = (role: 'viewer' | 'editor'): Record<string, Responder> => ({
  'GET /auth/session': () => json(200, { ...TEST_SESSION, workspace_role: role }),
});
const paths = (calls: Recorded[]) => calls.map((c) => `${c.method} ${c.path}`);
const nav = () => screen.getByRole('navigation', { name: 'Main' });
const tile = (label: string) => {
  const term = screen.getByText(label, { selector: 'dt' });
  const box = term.parentElement;
  if (box === null) throw new Error(`no tile ${label}`);
  return box;
};

describe('overview (signed in, REQ-248)', () => {
  it('REQ-248: a token tab keeps v1 workflows at #/ and never asks for the overview', async () => {
    const { calls } = renderConsole({
      hash: '',
      routes: { 'GET /workflows': () => json(200, []) },
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Workflows' })).toBeDefined();
    expect(within(nav()).queryByRole('link', { name: 'Overview' })).toBeNull();
    expect(paths(calls).some((p) => p.includes('/stats') || p.includes('/runs'))).toBe(false);
  });

  it('REQ-303: the range picker is the preview segmented control, short mono keys, the current in solid ink (D-3195)', async () => {
    renderSignedIn({ hash: '', routes: routes() });
    const range = await screen.findByRole('navigation', { name: 'Range' });
    expect(range).toHaveClass('inline-flex', 'border-border-strong', 'overflow-hidden');
    expect(
      within(range)
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual(['24h', '7d', '30d']);
    const current = within(range).getByRole('link', { name: '24h' });
    expect(current).toHaveAttribute('aria-current', 'true');
    expect(current).toHaveClass('bg-primary', 'font-mono');
    // Hairlines between the keys, none before the first.
    expect(current).not.toHaveClass('border-l');
    expect(within(range).getByRole('link', { name: '7d' })).toHaveClass('border-l');
  });

  it('REQ-248: New workflow sits beside the range for editors and up (D-3195)', async () => {
    renderSignedIn({ hash: '', routes: routes(asRole('editor')) });
    const create = await screen.findByRole('link', { name: 'New workflow' });
    expect(create.getAttribute('href')).toBe('#/new');
    expect(create.closest('[data-page-header]')).not.toBeNull();
  });

  it('REQ-248: a viewer sees no New workflow on the overview (D-3195)', async () => {
    renderSignedIn({ hash: '', routes: routes(asRole('viewer')) });
    await screen.findByRole('navigation', { name: 'Range' });
    await waitFor(() => tile('Runs'));
    expect(screen.queryByRole('link', { name: 'New workflow' })).toBeNull();
  });

  it('REQ-303: KPI tiles lift with the card elevation', async () => {
    renderSignedIn({ hash: '', routes: routes() });
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeDefined();
    // One joined strip, as in the app preview (D-2283): the strip lifts, not each tile.
    expect((await waitFor(() => tile('Runs'))).closest('dl')).toHaveClass('shadow-card');
  });

  it('REQ-302: the KPIs are one joined strip with trend lines, the lists sit in panels (D-2283)', async () => {
    renderSignedIn({ hash: '', routes: routes() });
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeDefined();
    const strip = (await waitFor(() => tile('Runs'))).closest('dl');
    expect(strip).toHaveClass('rounded-control', 'border', 'overflow-hidden');
    expect(tile('Runs')).toHaveClass('border-t', 'border-l');
    expect(tile('Runs').querySelector('svg[data-spark]')).toHaveAttribute('aria-hidden', 'true');
    expect(tile('Success rate').querySelector('svg[data-spark]')).not.toBeNull();
    const attention = await screen.findByRole('heading', { level: 2, name: 'Needs attention' });
    expect(attention.closest('[data-panel]')).toHaveClass('border', 'bg-surface');
    const recent = await screen.findByRole('heading', { level: 2, name: 'Recent runs' });
    expect(recent.closest('[data-panel]')).not.toBeNull();
  });

  it('REQ-248: tiles show the change against the window before, in words as well as colour (D-2285)', async () => {
    const previous = `/stats?from=${enc('2026-11-29T13:00:00.000Z')}&to=${enc(FROM_24H)}&bucket=hour`;
    renderSignedIn({
      hash: '',
      routes: routes({
        [`GET ${previous}`]: () =>
          json(
            200,
            stats({
              runs: {
                total: 1000,
                by_status: { ...zero, succeeded: 900, failed: 20, cancelled: 2 },
                by_trigger: { manual: 0, webhook: 1000 },
              },
              success_rate: 0.99,
              duration_ms: { p50: 1000, p95: 30_000 },
            }),
          ),
      }),
    });
    const runsTile = await waitFor(() => {
      const box = tile('Runs');
      expect(box.querySelector('[data-change]')).not.toBeNull();
      return box;
    });
    // 1234 against 1000: up 23.4%, the good way for runs.
    expect(runsTile).toHaveTextContent(/up 23\.4% vs prior 24h/);
    expect(runsTile.querySelector('[data-change]')).toHaveAttribute('data-change', 'good');
    // A p95 of 42 s against 30 s: up 40%, the bad way.
    const slower = tile('p95 duration').querySelector('[data-change]');
    expect(slower).toHaveAttribute('data-change', 'bad');
    expect(slower).toHaveClass('text-danger-text');
    expect(slower).toHaveTextContent(/up 40%/);
    expect(tile('p95 duration')).toHaveTextContent(/up 40% vs prior 24h/);
    expect(tile('Success rate').querySelector('[data-change]')).toHaveAttribute(
      'data-change',
      'bad',
    );
    expect(tile('Success rate').querySelector('svg[data-spark]')).toHaveClass('text-success-solid');
  });

  it('REQ-248: without the window before, the tiles show no change and nothing breaks (D-2285)', async () => {
    renderSignedIn({ hash: '', routes: routes() });
    await waitFor(() => tile('Runs'));
    expect(document.querySelector('[data-change]')).toBeNull();
  });

  it('REQ-248: the h1 is the sentence of what waits on people and what failed, in status colours (D-3195)', async () => {
    renderSignedIn({ hash: '', routes: routes() });
    const h1 = await screen.findByRole('heading', {
      level: 1,
      name: '3 approvals wait for a decision. 30 runs failed in the last 24 hours.',
    });
    expect(within(h1).getByText('30 runs failed')).toHaveClass('text-danger-text');
    expect(screen.queryByRole('heading', { level: 1, name: 'Overview' })).toBeNull();
    // The browser tab keeps the page's name.
    expect(document.title).toBe('Overview · Relay');
  });

  it('REQ-248: the eyebrow names the environment, the range and when the numbers were read (D-3195)', async () => {
    renderSignedIn({ hash: '', routes: routes() });
    await screen.findByRole('heading', { level: 1, name: /for a decision/ });
    const eyebrow = document.querySelector('[data-eyebrow]');
    await waitFor(() => {
      expect(eyebrow).toHaveTextContent(/^Graded · Last 24 hours · updated \d\d:\d\d$/);
    });
    expect(eyebrow).toHaveClass('label-caps');
  });

  it('REQ-248: Needs attention rows carry a status-coloured icon square beside the chip (D-2285)', async () => {
    renderSignedIn({ hash: '', routes: routes() });
    const attention = await screen.findByRole('heading', { level: 2, name: 'Needs attention' });
    const panel = attention.closest<HTMLElement>('[data-panel]');
    if (panel === null) throw new Error('no panel');
    const row = (await within(panel).findByText('run_failed_1')).closest<HTMLElement>('[data-row]');
    if (row === null) throw new Error('no row for the failed run');
    const square = row.querySelector('span[aria-hidden="true"]');
    expect(square).toHaveClass('bg-status-failed-bg', 'text-status-failed-fg');
    expect(within(row).getByText('Failed')).toBeDefined();
  });

  it('REQ-248: a p95 from none in the window before reads "from 0", the bad way (D-2285, D-3196)', async () => {
    const previous = `/stats?from=${enc('2026-11-29T13:00:00.000Z')}&to=${enc(FROM_24H)}&bucket=hour`;
    renderSignedIn({
      hash: '',
      routes: routes({
        [`GET ${previous}`]: () =>
          json(
            200,
            stats({
              runs: {
                total: 1000,
                by_status: { ...zero, succeeded: 1000 },
                by_trigger: { manual: 0, webhook: 1000 },
              },
              duration_ms: { p50: 0, p95: 0 },
            }),
          ),
      }),
    });
    const change = await waitFor(() => {
      const found = tile('p95 duration').querySelector('[data-change]');
      if (found === null) throw new Error('no change yet');
      return found;
    });
    expect(change).toHaveAttribute('data-change', 'bad');
    expect(change).toHaveTextContent(/up from 0/);
  });

  it("REQ-241: the user button leads with the person's initials on the accent (D-2287)", async () => {
    renderSignedIn({ hash: '', routes: routes() });
    const avatar = await waitFor(() => {
      const found = document.querySelector('[data-avatar]');
      if (found === null) throw new Error('no avatar yet');
      return found;
    });
    expect(avatar).toHaveAttribute('aria-hidden', 'true');
    expect(avatar).toHaveClass('bg-accent', 'text-on-primary');
    expect(avatar.textContent).toMatch(/^[A-Z]{1,2}$/);
  });

  it('REQ-302: KPI tiles label with label-caps and set their numbers in Plex Mono', async () => {
    renderSignedIn({ hash: '', routes: routes() });
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeDefined();
    const box = await waitFor(() => tile('Runs'));
    expect(within(box).getByText('Runs', { selector: 'dt' })).toHaveClass('label-caps');
    expect(box.querySelector('dd')).toHaveClass('font-mono');
  });

  it('REQ-248: a session lands on the overview at #/, titled and marked in the nav', async () => {
    const { calls } = renderSignedIn({ hash: '', routes: routes() });
    expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeDefined();
    await waitFor(() => {
      expect(document.title).toBe('Overview · Relay');
    });
    const link = within(nav()).getByRole('link', { name: 'Overview' });
    expect(link.getAttribute('aria-current')).toBe('page');
    expect(link.getAttribute('href')).toBe('#/');
    await waitFor(() => {
      expect(paths(calls)).toEqual(
        expect.arrayContaining([
          `GET ${STATS_24H}`,
          `GET ${RECENT}`,
          `GET ${ATTENTION_24H}`,
          `GET ${PENDING}`,
        ]),
      );
    });
    // The overview replaces the workflows list as home, so it doesn't load it too.
    expect(paths(calls).some((p) => p.startsWith('GET /workflows'))).toBe(false);
  });

  it('REQ-248: the preview five tiles: runs, success rate, waiting on people, p95 duration and AI tokens (D-3196)', async () => {
    renderSignedIn({ hash: '', routes: routes() });
    await screen.findByText('Runs', { selector: 'dt' });
    expect([...document.querySelectorAll('dl dt')].map((dt) => dt.textContent)).toEqual([
      'Runs',
      'Success rate',
      'Waiting on people',
      'p95 duration',
      'AI tokens',
    ]);
    const runsLink = await within(tile('Runs')).findByRole('link');
    expect(runsLink.textContent).toContain('1,234');
    expect(runsLink.getAttribute('href')).toBe('#/runs?range=24h');
    // The link's hit area covers the whole tile, as in the preview.
    expect(runsLink).toHaveClass('after:absolute', 'after:inset-0');
    expect(tile('Runs')).toHaveClass('relative');
    // The unit is set small beside the number.
    expect(tile('Success rate').textContent).toContain('96.7%');
    expect(within(tile('Success rate')).getByText('%', { selector: 'small' })).toBeDefined();
    const waiting = within(tile('Waiting on people')).getByRole('link');
    expect(waiting.textContent).toContain('3');
    expect(waiting.getAttribute('href')).toBe('#/approvals');
    expect(tile('p95 duration').textContent).toContain('42s');
    expect(tile('p95 duration')).toHaveTextContent('Start to finish, waits included');
    expect(tile('AI tokens').textContent).toContain('98,765');
    expect(tile('AI tokens')).toHaveTextContent('Dollars come with the usage ledger');
  });

  it('REQ-248: the chart has one column per hour, empty hours filled, each described in words', async () => {
    renderSignedIn({ hash: '', routes: routes() });
    const chart = await screen.findByRole('list', {
      name: 'Runs created in the last 24 hours, per hour',
    });
    const columns = within(chart).getAllByRole('listitem');
    expect(columns).toHaveLength(24);
    expect(columns[0]?.textContent).toMatch(/13:00 UTC: 10 runs, 2 failed, 8 succeeded/);
    expect(columns[1]?.textContent).toMatch(/14:00 UTC: 0 runs, 0 failed$/);
    expect(columns[23]?.textContent).toMatch(/12:00 UTC: 4 runs, 0 failed, 1 cancelled, 3 running/);
    // Only the last column is in the tab order; the rest are reached with the arrow keys.
    expect(columns.map((c) => c.tabIndex)).toEqual([...Array<number>(23).fill(-1), 0]);
    // The legend sits in the chart panel's head, as in the preview (D-3197).
    const legend = document.querySelector('[data-legend]');
    expect(legend?.closest('[data-panel]')).toHaveTextContent(/^Runs by status, per hour/);
    expect([...(legend?.querySelectorAll('li') ?? [])].map((li) => li.textContent)).toEqual([
      'Succeeded',
      'Failed',
      'Needs approval',
      'Other runs',
    ]);
  });

  it('REQ-248: empty hours draw a baseline tick, and the worst hour for failures is named', async () => {
    const { container } = renderSignedIn({ hash: '', routes: routes() });
    await screen.findByRole('list', { name: /Runs created/ });
    const svg = container.querySelector('figure svg');
    if (svg === null) throw new Error('no bars');
    // 24 hours, two with runs: the other 22 read as zero, not as missing (D-1988).
    const ticks = svg.querySelectorAll('rect[data-series="empty"]');
    expect(ticks).toHaveLength(22);
    expect(ticks[0]?.getAttribute('class')).toBe('chart-empty');
    expect(Number(ticks[0]?.getAttribute('height'))).toBeLessThan(1);
    // The peak is said in words in the caption, and marked over its column for the eye.
    const caption = container.querySelector('figcaption');
    expect(caption).toHaveTextContent(/Most failures: 2 at \w+ \d+, 13:00 UTC/);
    const marks = container.querySelectorAll('[data-peak]');
    expect(marks).toHaveLength(1);
    // The preview's annotation: the count and the hour.
    expect(marks[0]).toHaveTextContent('2 failures at 13:00');
    expect(marks[0]?.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  it('REQ-248: bars are drawn to scale, succeeded on the baseline and failed on top, solid (D-3197)', async () => {
    const { container } = renderSignedIn({ hash: '', routes: routes() });
    await screen.findByRole('list', { name: /Runs created/ });
    const svg = container.querySelector('figure svg');
    if (svg === null) throw new Error('no bars');
    // The tallest column holds 10 runs, so the axis tops out at 10 and that column fills it.
    expect(svg.getAttribute('viewBox')).toBe('0 0 240 100');
    const failed = svg.querySelectorAll('rect[data-series="failed"]');
    const succeeded = svg.querySelectorAll('rect[data-series="succeeded"]');
    const other = svg.querySelectorAll('rect[data-series="other"]');
    expect(failed).toHaveLength(1);
    // Stacked as in the preview (D-3197): the 8 successes on the baseline, the failures on top.
    expect(succeeded).toHaveLength(1);
    expect(succeeded[0]).toHaveClass('chart-succeeded');
    expect(other).toHaveLength(1);
    expect(succeeded[0]?.getAttribute('y')).toBe('20');
    expect(succeeded[0]?.getAttribute('height')).toBe('80');
    // 19 tall: the 2 failures above the successes, less a 1-unit gap.
    const [bar] = failed;
    expect(bar?.getAttribute('y')).toBe('0');
    expect(bar?.getAttribute('height')).toBe('19');
    // The pattern only shows its hatch under forced colours; its gap is transparent otherwise.
    expect(bar?.getAttribute('fill')).toMatch(/^url\(#hatch-[A-Za-z0-9_-]+\)$/);
    expect(
      svg.querySelector(`pattern[id="${(bar?.getAttribute('fill') ?? '').slice(5, -1)}"]`),
    ).not.toBeNull();
    // The last hour: 4 runs, none failed, 40% of the plot.
    expect(other[0]?.getAttribute('y')).toBe('60');
    expect(other[0]?.getAttribute('x')).toBe('232');
    expect(screen.getByText('10', { selector: 'figure span' })).toBeDefined();
  });

  it('REQ-248: a column stacks succeeded, the rest, needs approval, then failed, from the baseline up (D-3197)', async () => {
    const mixed = {
      ...zero,
      failed: 1,
      waiting_approval: 2,
      succeeded: 5,
      running: 1,
      cancelled: 1,
    };
    const { container } = renderSignedIn({
      hash: '',
      routes: routes({
        [`GET ${STATS_24H}`]: () =>
          json(200, stats({ series: [{ start: '2026-12-01T12:00:00.000Z', by_status: mixed }] })),
      }),
    });
    await screen.findByRole('list', { name: /Runs created/ });
    const rects = [
      ...(container.querySelector('figure svg')?.querySelectorAll('rect[data-series]') ?? []),
    ].filter((r) => r.getAttribute('data-series') !== 'empty');
    expect(rects.map((r) => r.getAttribute('data-series'))).toEqual([
      'succeeded',
      'other',
      'waiting',
      'failed',
    ]);
    const ys = rects.map((r) => Number(r.getAttribute('y')));
    expect(ys).toEqual([...ys].sort((a, b) => b - a));
    expect(rects[2]).toHaveClass('chart-waiting');
  });

  it('REQ-248: hovering or focusing a column shows its numbers; arrow keys, Home and End move', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '', routes: routes() });
    const chart = await screen.findByRole('list', { name: /Runs created/ });
    const columns = within(chart).getAllByRole('listitem');
    const first = columns[0];
    const last = columns[23];
    if (first === undefined || last === undefined) throw new Error('no columns');
    const readout = () => document.querySelector('figure [data-tooltip]')?.textContent;
    expect(readout()).toBe('Point at or focus a column for its numbers.');
    fireEvent.mouseEnter(first);
    expect(readout()).toMatch(/13:00 UTC: 10 runs, 2 failed/);
    fireEvent.mouseLeave(chart);
    expect(readout()).toBe('Point at or focus a column for its numbers.');

    await user.tab();
    while (document.activeElement !== last) await user.tab();
    expect(readout()).toMatch(/12:00 UTC: 4 runs/);
    // Escape hides the numbers and leaves focus where it was (WCAG 1.4.13).
    await user.keyboard('{Escape}');
    expect(readout()).toBe('Point at or focus a column for its numbers.');
    expect(document.activeElement).toBe(last);
    await user.keyboard('{Home}');
    expect(document.activeElement).toBe(first);
    expect(first.tabIndex).toBe(0);
    expect(last.tabIndex).toBe(-1);
    await user.keyboard('{ArrowRight}');
    expect(document.activeElement).toBe(columns[1]);
    await user.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(document.activeElement).toBe(first);
    await user.keyboard('{End}');
    expect(document.activeElement).toBe(last);
  });

  it('REQ-248: the same numbers are in a table, every status per hour', async () => {
    renderSignedIn({ hash: '', routes: routes() });
    const table = await screen.findByRole('table', {
      name: 'Runs created in the last 24 hours, per hour, times in UTC',
      hidden: true,
    });
    const rows = within(table).getAllByRole('row', { hidden: true });
    expect(rows).toHaveLength(25);
    const cells = (i: number) =>
      within(rows[i] ?? table)
        .getAllByRole('cell', { hidden: true })
        .map((c) => c.textContent);
    // Runs, failed, succeeded, cancelled, running, queued, waiting.
    expect(cells(1)).toEqual(['10', '2', '8', '0', '0', '0', '0']);
    expect(cells(24)).toEqual(['4', '0', '0', '1', '3', '0', '0']);
  });

  it('REQ-248: switching range keeps the previous chart while the next stats load', async () => {
    const user = userEvent.setup();
    renderSignedIn({
      hash: '',
      routes: routes({
        [`GET ${STATS_7D}`]: () => new Promise<Response>(() => {}),
        [`GET /runs?status=failed%2Ccancelled&createdFrom=${enc(FROM_7D)}`]: () =>
          json(200, runs([])),
      }),
    });
    expect(
      await screen.findByRole('list', { name: 'Runs created in the last 24 hours, per hour' }),
    ).toBeDefined();

    await user.click(screen.getByRole('link', { name: '7d' }));

    expect(
      screen.getByRole('list', { name: 'Runs created in the last 24 hours, per hour' }),
    ).toBeDefined();
    expect(screen.queryByText('Loading…')).toBeNull();
  });

  it('REQ-248: the range is in the URL; 7 days asks for daily buckets and draws 7 columns', async () => {
    const { calls } = renderSignedIn({
      hash: '#/?range=7d',
      routes: routes({
        [`GET ${STATS_7D}`]: () =>
          json(
            200,
            stats({
              from: FROM_7D,
              bucket: 'day',
              series: [{ start: '2026-11-27T00:00:00.000Z', by_status: { ...zero, failed: 5 } }],
            }),
          ),
        [`GET /runs?status=failed%2Ccancelled&createdFrom=${enc(FROM_7D)}`]: () =>
          json(200, runs([])),
      }),
    });
    const chart = await screen.findByRole('list', {
      name: 'Runs created in the last 7 days, per day',
    });
    const columns = within(chart).getAllByRole('listitem');
    expect(columns).toHaveLength(7);
    expect(columns[2]?.textContent).toMatch(/UTC: 5 runs, 5 failed/);
    const ranges = screen.getByRole('navigation', { name: 'Range' });
    expect(within(ranges).getByRole('link', { name: '7d' }).getAttribute('aria-current')).toBe(
      'true',
    );
    expect(within(ranges).getByRole('link', { name: '24h' }).getAttribute('href')).toBe('#/');
    expect(within(ranges).getByRole('link', { name: '30d' }).getAttribute('href')).toBe(
      '#/?range=30d',
    );
    expect(within(tile('Runs')).getByRole('link').getAttribute('href')).toBe('#/runs?range=7d');
    expect(paths(calls)).not.toContain(`GET ${STATS_24H}`);
  });

  it('REQ-248: 30 days draws 30 daily columns, labelled every fifth day', async () => {
    const from30 = '2026-11-02T00:00:00.000Z';
    const { container } = renderSignedIn({
      hash: '#/?range=30d',
      routes: routes({
        [`GET /stats?from=${enc(from30)}&bucket=day`]: () =>
          json(200, stats({ from: from30, bucket: 'day', series: [] })),
        [`GET /runs?status=failed%2Ccancelled&createdFrom=${enc(from30)}`]: () =>
          json(200, runs([])),
      }),
    });
    const chart = await screen.findByRole('list', {
      name: 'Runs created in the last 30 days, per day',
    });
    expect(within(chart).getAllByRole('listitem')).toHaveLength(30);
    const ticks = [
      ...container.querySelectorAll('figure [aria-hidden="true"].flex.gap-0\\.5 > span'),
    ]
      .map((t) => t.textContent)
      .filter((t) => t !== '');
    expect(ticks).toHaveLength(6);
  });

  it('REQ-248: a list that fails shows its error and never reads as nothing needing attention', async () => {
    renderSignedIn({
      hash: '',
      routes: routes({
        [`GET ${PENDING}`]: () => apiError(403, 'forbidden', 'Approvals are not readable'),
        [`GET ${ATTENTION_24H}`]: () => json(200, runs([])),
      }),
    });
    const section = await screen.findByRole('region', { name: 'Needs attention' });
    expect(await within(section).findByText('Approvals are not readable')).toBeDefined();
    expect(within(section).queryByText(/Nothing needs attention/)).toBeNull();
  });

  it('REQ-248: an unknown range falls back to 24 hours', async () => {
    renderSignedIn({ hash: '#/?range=1y', routes: routes() });
    expect(
      await screen.findByRole('list', { name: 'Runs created in the last 24 hours, per hour' }),
    ).toBeDefined();
  });

  it('REQ-248: Needs attention is one list whose rows are links, with a count in the head (D-3197)', async () => {
    renderSignedIn({ hash: '', routes: routes() });
    const section = await screen.findByRole('region', { name: 'Needs attention' });
    // The run list waits for the profile (REQ-372), so it can land after the approvals.
    await within(section).findByRole('link', { name: failedRun.workflow_name });
    expect(within(section).getAllByRole('list')).toHaveLength(1);
    expect(within(section).queryAllByRole('heading', { level: 3 })).toEqual([]);
    const links = within(section).getAllByRole('link');
    expect(links.map((l) => [l.textContent, l.getAttribute('href')])).toEqual([
      ['Expense needs approval (apr_old)', '#/approvals?approval=apr_old'],
      ['Expense needs approval (apr_new)', '#/approvals?approval=apr_new'],
      [failedRun.workflow_name, '#/runs/run_failed_1'],
      ['All approvals waiting', '#/approvals'],
      ['All failed or cancelled runs', '#/runs?range=24h&status=failed%2Ccancelled'],
    ]);
    // Each row's link covers the row, as the preview's rows are links.
    expect(links[0]).toHaveClass('after:absolute', 'after:inset-0');
    expect(links[0]?.closest('li')).toHaveClass('relative');
    expect(section.textContent).toContain('HTTP 502 from the ledger');
    expect(within(section).getByText('3', { selector: 'h2 ~ span' })).toHaveClass('font-mono');
    // Outside production there is no Acknowledge, and no Review or Open run buttons either.
    expect(within(section).queryByRole('button')).toBeNull();
  });

  it('REQ-248: rows lead with an icon tile tinted for what they are about (D-3197)', async () => {
    renderSignedIn({ hash: '', routes: routes() });
    const section = await screen.findByRole('region', { name: 'Needs attention' });
    const run = (await within(section).findByText('run_failed_1')).closest<HTMLElement>('li');
    const approvalRow = within(section)
      .getByRole('link', { name: 'Expense needs approval (apr_old)' })
      .closest<HTMLElement>('li');
    expect(run?.querySelector('span[aria-hidden="true"]')).toHaveClass('bg-status-failed-bg');
    expect(approvalRow?.querySelector('span[aria-hidden="true"]')).toHaveClass(
      'bg-status-waiting-approval-bg',
    );
  });

  it('REQ-248: a failed list says so in the preview callout, not a red box (D-3197)', async () => {
    renderSignedIn({
      hash: '',
      routes: routes({
        [`GET ${PENDING}`]: () => apiError(403, 'forbidden', 'Approvals are not readable'),
      }),
    });
    const section = await screen.findByRole('region', { name: 'Needs attention' });
    const alert = await within(section).findByRole('alert');
    expect(alert).toHaveClass('border-l-2', 'border-l-danger-solid', 'bg-danger-subtle');
  });

  it('REQ-248: with nothing waiting and nothing failed the attention list says so', async () => {
    renderSignedIn({
      hash: '',
      routes: routes({
        [`GET ${ATTENTION_24H}`]: () => json(200, runs([])),
        [`GET ${PENDING}`]: () => json(200, approvals([])),
      }),
    });
    const section = await screen.findByRole('region', { name: 'Needs attention' });
    expect(await within(section).findByText(/Nothing needs attention/)).toBeDefined();
  });

  it('REQ-248: recent runs is the preview table of the newest 10, with a live chip and All runs (D-3198)', async () => {
    renderSignedIn({ hash: '', routes: routes() });
    const section = await screen.findByRole('region', { name: 'Recent runs' });
    const table = await within(section).findByRole('table');
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((th) => th.textContent),
    ).toEqual(['Status', 'Run', 'Workflow', 'Started', 'Duration']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(10);
    expect(within(rows[0] ?? table).getByRole('link', { name: 'run_recent_0' })).toHaveAttribute(
      'href',
      '#/runs/run_recent_0',
    );
    expect(within(section).getByText('live')).toBeDefined();
    const all = within(section).getByRole('link', { name: 'All runs' });
    expect(all.getAttribute('href')).toBe('#/runs');
    expect(all.closest('h2')).toBeNull();
  });

  it('REQ-248: Started shows when a run began executing, and a dash before it has', async () => {
    const queued = summaryOf(
      runOf(WF, {
        run_id: 'run_queued',
        status: 'queued',
        created_at: '2026-12-01T12:00:00.000Z',
        started_at: null,
      }),
    );
    const ran = summaryOf(
      runOf(WF, {
        run_id: 'run_ran',
        status: 'succeeded',
        created_at: '2026-12-01T11:00:00.000Z',
        started_at: '2026-12-01T11:10:00.000Z',
      }),
    );
    renderSignedIn({
      hash: '',
      routes: routes({ [`GET ${RECENT}`]: () => json(200, runs([queued, ran])) }),
    });
    const table = await within(
      await screen.findByRole('region', { name: 'Recent runs' }),
    ).findByRole('table');
    const [first, second] = within(table).getAllByRole('row').slice(1);
    expect(within(first ?? table).getAllByRole('cell')[3]).toHaveTextContent(/^—$/);
    expect(second?.querySelector('time')).toHaveAttribute('datetime', '2026-12-01T11:10:00.000Z');
  });

  it('REQ-248: an editor in production gets recent runs full width and never reads /ops/health (D-3199)', async () => {
    const { calls } = renderSignedIn({
      hash: '',
      routes: routes({
        'GET /ops/flags': () => json(200, { profile: 'production', flags: [] }),
        'GET /runs?status=failed%2Ccancelled&unacknowledged=true': () => json(200, runs([])),
        'GET /auth/session': () => json(200, { ...TEST_SESSION, workspace_role: 'editor' }),
      }),
    });
    const section = await screen.findByRole('region', { name: 'Recent runs' });
    await within(section).findByRole('table');
    expect(screen.queryByRole('region', { name: 'Queue and workers' })).toBeNull();
    expect(section.parentElement?.className).not.toMatch(/xl:grid-cols-/);
    expect(paths(calls)).not.toContain('GET /ops/health');
  });

  it('REQ-248: an admin in production sees Queue and workers from one /ops/health read (D-3199)', async () => {
    const health = {
      status: 'ok',
      checked_at: NOW.toISOString(),
      checks: [
        {
          name: 'queue',
          status: 'ok',
          summary: '3 jobs due now',
          details: { due: 3, live_workers: 2 },
        },
        {
          name: 'leases',
          status: 'ok',
          summary: '2 jobs leased',
          details: { leased: 2, expired: 0, oldest_expired_seconds: null, reclaimed: 1 },
        },
        {
          name: 'workers',
          status: 'ok',
          summary: '2 live workers on 2.0.0',
          details: {
            live: 2,
            versions: ['2.0.0'],
            feature_sets: [[]],
            workers: [
              { owner: 'w-1', version: '2.0.0', features: [] },
              { owner: 'w-3', version: null, features: null },
            ],
          },
        },
      ],
    };
    const { calls } = renderSignedIn({
      hash: '',
      routes: routes({
        'GET /ops/flags': () => json(200, { profile: 'production', flags: [] }),
        'GET /runs?status=failed%2Ccancelled&unacknowledged=true': () => json(200, runs([])),
        'GET /ops/health': () => json(200, health),
        'GET /auth/session': () => json(200, { ...TEST_SESSION, workspace_role: 'admin' }),
      }),
    });
    const panel = await screen.findByRole('region', { name: 'Queue and workers' });
    expect(await within(panel).findByText('jobs due now')).toBeDefined();
    expect(panel).toHaveTextContent('3jobs due now');
    expect(panel).toHaveTextContent('Postgres · SKIP LOCKED');
    const rows = within(panel)
      .getAllByRole('row')
      .slice(1)
      .map((r) => r.textContent);
    expect(rows).toEqual(['w-12.0.0', 'w-3not announced']);
    expect(panel).toHaveTextContent(/1 lease was reclaimed after a worker stopped/);
    // Beside Recent runs on a wide screen.
    const recent = screen.getByRole('region', { name: 'Recent runs' });
    expect(recent.parentElement).toBe(panel.parentElement);
    expect(recent.parentElement?.className).toMatch(/xl:grid-cols-/);
    // The overview's reads, with the health read added explicitly.
    expect(paths(calls).filter((p) => p === 'GET /ops/health')).toEqual(['GET /ops/health']);
  });

  it('REQ-248: a stats failure blanks the tiles and chart and says so; the lists still work', async () => {
    renderSignedIn({
      hash: '',
      routes: routes({ [`GET ${STATS_24H}`]: () => apiError(403, 'forbidden', 'no') }),
    });
    expect(await screen.findByText(/numbers for this range couldn’t load/)).toBeDefined();
    expect(tile('Runs').textContent).toContain('unknown');
    expect(screen.queryByRole('list', { name: /Runs created/ })).toBeNull();
    const recent = screen.getByRole('region', { name: 'Recent runs' });
    expect(within(await within(recent).findByRole('table')).getAllByRole('row')).toHaveLength(11);
  });

  it('REQ-248: the overview has no axe violations', async () => {
    const { container } = renderSignedIn({ hash: '', routes: routes() });
    await screen.findByRole('list', { name: /Runs created/ });
    await within(screen.getByRole('region', { name: 'Recent runs' })).findByRole('table');
    expect(await axeViolations(container)).toEqual([]);
  });
  it('REQ-302: the chart and Needs attention share a row; Getting started and recent runs follow', async () => {
    renderSignedIn({ hash: '', routes: routes() });
    const chart = await screen.findByRole('list', { name: /Runs created/ });
    const attention = screen.getByRole('heading', { level: 2, name: 'Needs attention' });
    const recent = screen.getByRole('region', { name: 'Recent runs' });
    const row = attention.closest('section')?.parentElement;
    expect(row?.className).toMatch(/xl:grid-cols-/);
    expect(row?.contains(chart)).toBe(true);
    expect(row?.contains(recent)).toBe(false);
    const after = (a: Element, b: Element) =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    expect(after(chart, attention)).toBe(true);
    expect(after(attention, recent)).toBe(true);
    const getting = screen.queryByRole('region', { name: 'Getting started' });
    if (getting !== null) {
      // The preview's panel frame, Hide in its head bar (D-3198).
      expect(getting).toHaveAttribute('data-panel');
      expect(after(attention, getting)).toBe(true);
      expect(after(getting, recent)).toBe(true);
    }
  });
});
