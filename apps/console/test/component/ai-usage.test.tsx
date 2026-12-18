// @vitest-environment jsdom
import '../support/dom.js';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AiSpend, AiSpendBreakdown, AiSpendForecast } from '@relay/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations } from '../support/axe.js';
import { apiError, json, type Responder } from '../support/fake-api.js';
import { pageHeading, renderConsole, renderSignedIn } from '../support/render.js';

const NOW = new Date('2026-12-06T12:00:00.000Z');
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const zero = {
  calls: 0,
  prompt_tokens: 0,
  completion_tokens: 0,
  cost_micros: '0',
  unpriced_calls: 0,
  cache_hits: 0,
};
const span = { from: '2026-11-06T12:00:00.000000Z', to: '2026-12-06T12:00:00.000000Z' };

const spend: AiSpend = {
  ...span,
  total: {
    calls: 4,
    prompt_tokens: 1200,
    completion_tokens: 300,
    cost_micros: '3000000',
    unpriced_calls: 1,
    cache_hits: 0,
  },
  workflows: [
    {
      workflow_id: 'wf_triage',
      calls: 3,
      prompt_tokens: 900,
      completion_tokens: 200,
      cost_micros: '2000000',
      unpriced_calls: 0,
      cache_hits: 0,
    },
    {
      workflow_id: 'wf_refund',
      calls: 1,
      prompt_tokens: 300,
      completion_tokens: 100,
      cost_micros: '1000000',
      unpriced_calls: 1,
      cache_hits: 0,
    },
  ],
  runs: [
    {
      run_id: 'run_a',
      workflow_id: 'wf_triage',
      calls: 2,
      prompt_tokens: 600,
      completion_tokens: 150,
      cost_micros: '1500000',
      unpriced_calls: 0,
      cache_hits: 0,
    },
  ],
};
const empty: AiSpend = { ...span, total: zero, workflows: [], runs: [] };

const flags = (profile: string, value: boolean): Response =>
  json(200, {
    profile,
    flags: [
      {
        name: 'RELAY_COST_LEDGER',
        value,
        source: 'env',
        graded: 'forced_off',
        description: 'ledger',
      },
    ],
  });

const from = (ms: number) => encodeURIComponent(new Date(NOW.getTime() - ms).toISOString());
// The page opens on the month to date (D-3214): from the UTC month's start.
const MONTH_START = encodeURIComponent('2026-12-01T00:00:00.000Z');
const MONTH = `GET /stats/ai-spend?from=${MONTH_START}`;
const WEEK = `GET /stats/ai-spend?from=${from(7 * 86_400_000)}`;
const breakdown: AiSpendBreakdown = {
  ...span,
  total: spend.total,
  models: [
    {
      model: 'luna',
      calls: 3,
      prompt_tokens: 900,
      completion_tokens: 200,
      cost_micros: '2000000',
      unpriced_calls: 0,
      cache_hits: 0,
    },
    {
      model: 'mini',
      calls: 1,
      prompt_tokens: 300,
      completion_tokens: 100,
      cost_micros: '1000000',
      unpriced_calls: 1,
      cache_hits: 0,
    },
  ],
  nodes: [
    {
      workflow_id: 'wf_triage',
      node_id: 'classify',
      calls: 3,
      prompt_tokens: 900,
      completion_tokens: 200,
      cost_micros: '2000000',
      unpriced_calls: 0,
      cache_hits: 0,
    },
    {
      workflow_id: 'wf_refund',
      node_id: 'draft',
      calls: 1,
      prompt_tokens: 300,
      completion_tokens: 100,
      cost_micros: '1000000',
      unpriced_calls: 1,
      cache_hits: 0,
    },
  ],
  days: [
    {
      day: '2026-11-20',
      calls: 1,
      prompt_tokens: 300,
      completion_tokens: 100,
      cost_micros: '1000000',
      unpriced_calls: 1,
      cache_hits: 0,
    },
    {
      day: '2026-12-01',
      calls: 3,
      prompt_tokens: 900,
      completion_tokens: 200,
      cost_micros: '2000000',
      unpriced_calls: 0,
      cache_hits: 0,
    },
  ],
};
// The split reads up to the roll-up's own end, so a call booked between the two reads is in neither.
const UNTIL = `to=${encodeURIComponent(span.to)}`;
const SPLIT_MONTH = `GET /stats/ai-spend/breakdown?from=${MONTH_START}&${UNTIL}`;
const SPLIT_WEEK = `GET /stats/ai-spend/breakdown?from=${from(7 * 86_400_000)}&${UNTIL}`;
const ON: Record<string, Responder> = {
  'GET /ops/flags': () => flags('production', true),
  [SPLIT_MONTH]: () => json(200, breakdown),
  [SPLIT_WEEK]: () => json(200, breakdown),
};
const spendCalls = (calls: { path: string }[]) =>
  calls.map((c) => c.path).filter((p) => p.startsWith('/stats/ai-spend?'));
const mainNav = () => screen.getByRole('navigation', { name: 'Main' });

const FORECAST_DEC: AiSpendForecast = {
  as_of: NOW.toISOString(),
  month_start: '2026-12-01',
  month_end: '2026-12-31',
  history_days: 28,
  total: {
    month_to_date_micros: '3000000',
    projected_micros: '9000000',
    low_micros: '8000000',
    high_micros: '10000000',
  },
  workflows: [],
  models: [],
  budgets: [
    {
      scope: 'workspace',
      workflow_id: '',
      limit_micros: '20000000',
      spent_micros: '3000000',
      status: 'within',
      hit_on: null,
    },
  ],
};

describe('REQ-418: AI usage page', () => {
  it('REQ-418: a token tab gets no nav link and the page asks for a session, calling nothing', async () => {
    const { calls } = renderConsole({ hash: '#/ai/usage' });
    expect(
      await screen.findByText(
        "The AI usage page needs a signed-in session. A token tab can't open it.",
      ),
    ).toBeInTheDocument();
    expect(
      within(mainNav()).queryByRole('link', { name: 'Usage and cost' }),
    ).not.toBeInTheDocument();
    expect(calls.map((c) => c.path)).not.toContain('/ops/flags');
    expect(spendCalls(calls)).toEqual([]);
  });

  it.each([
    ['production with the flag off', flags('production', false)],
    ['graded', flags('graded', true)],
  ])(
    'REQ-418: %s shows the page as off, with its nav link marked Off and no call',
    async (_name, response) => {
      const { calls } = renderSignedIn({
        hash: '#/ai/usage',
        routes: { 'GET /ops/flags': () => response.clone() },
      });
      expect(
        await screen.findByText(
          'The AI usage page is off. It needs the production profile with RELAY_COST_LEDGER on.',
        ),
      ).toBeInTheDocument();
      // Off still links the page (D-2350), marked, so it can be found.
      expect(
        await within(mainNav()).findByRole('link', { name: 'Usage and cost, Off' }),
      ).toBeInTheDocument();
      expect(spendCalls(calls)).toEqual([]);
    },
  );

  it('REQ-418: with the ledger on, the nav links the page and it shows totals, workflows and runs', async () => {
    const { calls } = renderSignedIn({
      hash: '#/ai/usage',
      routes: { ...ON, [MONTH]: () => json(200, spend) },
    });
    await pageHeading('AI usage');
    const link = await within(mainNav()).findByRole('link', { name: 'Usage and cost' });
    expect(link).toHaveAttribute('href', '#/ai/usage');
    expect(link).toHaveAttribute('aria-current', 'page');
    const tiles = await screen.findByText('Spend, month to date');
    expect(tiles.closest('div')).toHaveTextContent('$3.001 unpriced');
    expect(screen.getByText('Tokens').closest('div')).toHaveTextContent(
      '1.5K4 calls · 1,200 in / 300 out',
    );
    expect(screen.getByText(/Unpriced calls had no provider cost/)).toBeInTheDocument();

    const byWorkflow = screen.getByRole('table', { name: 'Spend by workflow, dearest first' });
    const rows = within(byWorkflow).getAllByRole('row').slice(1);
    expect(rows.map((r) => r.textContent)).toEqual([
      'wf_triage39002000$2.0066.6%',
      'wf_refund13001001$1.0033.3%',
    ]);
    expect(within(byWorkflow).getByRole('link', { name: 'wf_triage' })).toHaveAttribute(
      'href',
      '#/workflows/wf_triage',
    );
    const runs = screen.getByRole('table', { name: 'Dearest runs' });
    expect(within(runs).getByRole('link', { name: 'run_a' })).toHaveAttribute(
      'href',
      '#/runs/run_a',
    );
    expect(within(runs).getByText('$1.50')).toBeInTheDocument();
    expect(screen.queryByText(/Only the dearest 100/)).not.toBeInTheDocument();
    expect(spendCalls(calls)).toEqual([MONTH.slice(4)]);
  });

  it("REQ-338: a live simulation's spend lists as a simulation, with no link to a run that never existed", async () => {
    const simulated: AiSpend = {
      ...spend,
      runs: [
        ...spend.runs,
        {
          run_id: 'run_sim_0f1e2d3c4b5a69788796a5b4c3d2e1f0',
          workflow_id: 'wf_triage',
          calls: 1,
          prompt_tokens: 10,
          completion_tokens: 2,
          cost_micros: '1200',
          unpriced_calls: 0,
          cache_hits: 0,
        },
      ],
    };
    renderSignedIn({ hash: '#/ai/usage', routes: { ...ON, [MONTH]: () => json(200, simulated) } });
    await pageHeading('AI usage');
    const runs = await screen.findByRole('table', { name: 'Dearest runs' });
    expect(within(runs).getByText('Simulation 0f1e2d3c')).toBeInTheDocument();
    expect(
      within(runs)
        .getAllByRole('link')
        .map((a) => a.getAttribute('href')),
    ).toEqual(['#/runs/run_a']);
  });

  it('REQ-422: a window with cache hits shows the share the cache answered', async () => {
    const cached: AiSpend = { ...spend, total: { ...spend.total, calls: 3, cache_hits: 2 } };
    renderSignedIn({ hash: '#/ai/usage', routes: { ...ON, [MONTH]: () => json(200, cached) } });
    await pageHeading('AI usage');
    expect((await screen.findByText('Cache hit rate')).closest('div')).toHaveTextContent(
      '66%2 calls from the cache',
    );
  });

  it('REQ-422: with no hit and the gateway off the cache tile is a dash that says why', async () => {
    renderSignedIn({ hash: '#/ai/usage', routes: { ...ON, [MONTH]: () => json(200, spend) } });
    expect((await screen.findByText('Cache hit rate')).closest('div')).toHaveTextContent(
      '—unknownneeds the AI gateway',
    );
  });

  it('REQ-418: the six tiles say which numbers have no source yet, and the month shows its forecast against the budget', async () => {
    renderSignedIn({
      hash: '#/ai/usage',
      routes: {
        ...ON,
        [MONTH]: () => json(200, spend),
        'GET /stats/ai-spend/forecast': () => json(200, FORECAST_DEC),
      },
    });
    const tile = (label: string) => screen.getByText(label, { selector: 'dt' }).parentElement;
    expect(await screen.findByText('Forecast, Dec 31')).toBeInTheDocument();
    expect(tile('Forecast, Dec 31')).toHaveTextContent('$9.00range $8.00 to $10.00');
    expect(tile('Cache hit rate')).toHaveTextContent('—unknownneeds the AI gateway');
    expect(tile('Fallbacks')).toHaveTextContent('—unknownnot in the cost ledger yet');
    expect(tile('Schema repairs')).toHaveTextContent('—unknownper workflow, in AI step health');
    expect(screen.getAllByText('unknown')).toHaveLength(3);
  });

  it("REQ-418: after the month turns, last month's cached forecast is not shown beside the new month", async () => {
    let forecasts = 0;
    renderSignedIn({
      hash: '#/ai/usage',
      routes: {
        ...ON,
        [MONTH]: () => json(200, spend),
        [`GET /stats/ai-spend?from=${encodeURIComponent('2027-01-01T00:00:00.000Z')}`]: () =>
          json(200, spend),
        'GET /stats/ai-spend/forecast': () => {
          forecasts += 1;
          return forecasts === 1 ? json(200, FORECAST_DEC) : new Promise<Response>(() => undefined);
        },
      },
    });
    expect(await screen.findByText('Forecast, Dec 31')).toBeInTheDocument();
    vi.setSystemTime(new Date('2027-01-01T00:00:30.000Z'));
    window.location.hash = '#/runs';
    await pageHeading('Runs');
    window.location.hash = '#/ai/usage';
    await screen.findByRole('table', { name: 'Dearest runs' });
    await waitFor(() => {
      expect(forecasts).toBeGreaterThanOrEqual(2);
    });
    expect(screen.queryByText('Forecast, Dec 31')).not.toBeInTheDocument();
    expect(document.querySelector('[data-lead]')).toBeNull();
  });

  it('REQ-418: the forecast tile says when the forecast failed or has too little history, and never reads below the spend', async () => {
    const tile = () => screen.getByText(/^Forecast, /, { selector: 'dt' }).parentElement;
    const { unmount } = renderSignedIn({
      hash: '#/ai/usage',
      routes: {
        ...ON,
        [MONTH]: () => json(200, spend),
        'GET /stats/ai-spend/forecast': () => apiError(500, 'internal_error', 'Down'),
      },
    });
    await waitFor(() => {
      expect(tile()).toHaveTextContent("Forecast, month end—unknowncouldn't load");
    });
    unmount();
    const young = {
      as_of: NOW.toISOString(),
      month_start: '2026-12-01',
      month_end: '2026-12-31',
      history_days: 3,
      total: {
        month_to_date_micros: '3000000',
        projected_micros: null,
        low_micros: null,
        high_micros: null,
      },
      workflows: [],
      models: [],
      budgets: [],
    };
    const { unmount: second } = renderSignedIn({
      hash: '#/ai/usage',
      routes: {
        ...ON,
        [MONTH]: () => json(200, spend),
        'GET /stats/ai-spend/forecast': () => json(200, young),
      },
    });
    await waitFor(() => {
      expect(tile()).toHaveTextContent('Forecast, Dec 31—unknownneeds 7 days of history');
    });
    second();
    const low = {
      ...young,
      history_days: 28,
      total: {
        ...young.total,
        projected_micros: '2900000',
        low_micros: '2600000',
        high_micros: '3200000',
      },
    };
    renderSignedIn({
      hash: '#/ai/usage',
      routes: {
        ...ON,
        [MONTH]: () => json(200, spend),
        'GET /stats/ai-spend/forecast': () => json(200, low),
      },
    });
    await waitFor(() => {
      expect(tile()).toHaveTextContent('Forecast, Dec 31$3.00range $3.00 to $3.20');
    });
  });

  it('REQ-418: the chart adds the month up and draws its forecast and budget, and a week draws neither', async () => {
    const user = userEvent.setup();
    renderSignedIn({
      hash: '#/ai/usage',
      routes: {
        ...ON,
        [MONTH]: () => json(200, spend),
        [WEEK]: () => json(200, spend),
        'GET /stats/ai-spend/forecast': () => json(200, FORECAST_DEC),
      },
    });
    const chart = await screen.findByRole('region', {
      name: 'Cumulative spend against the budget',
    });
    await waitFor(() => {
      expect(chart.querySelector('[data-forecast]')).not.toBeNull();
    });
    expect(chart.querySelector('[data-budget]')).not.toBeNull();
    expect(chart).toHaveTextContent('ActualForecastForecast rangeBudget');
    // The line ends at the window's total, and the rule is labelled with the budget.
    expect(chart).toHaveTextContent('$3.00 so far');
    expect(chart).toHaveTextContent('budget $20');
    // The day table still speaks every day for assistive tech.
    expect(within(chart).getByRole('table', { name: 'Spend by day, UTC' })).toBeInTheDocument();
    const picker = screen.getByRole('group', { name: 'Window' });
    await user.click(within(picker).getByRole('button', { name: '7d' }));
    const week = await screen.findByRole('region', {
      name: 'Cumulative spend against the budget',
    });
    await waitFor(() => {
      expect(week.querySelector('[data-spend-days]')).not.toBeNull();
    });
    expect(week.querySelector('[data-forecast]')).toBeNull();
    expect(week.querySelector('[data-budget]')).toBeNull();
    expect(week).not.toHaveTextContent('Forecast');
    expect(week).toHaveTextContent('Actual');
  });

  it('REQ-418: a month with a projection but no range and no budget keys only what it draws', async () => {
    const bare: AiSpendForecast = {
      ...FORECAST_DEC,
      total: { ...FORECAST_DEC.total, low_micros: null, high_micros: null },
      budgets: [],
    };
    renderSignedIn({
      hash: '#/ai/usage',
      routes: {
        ...ON,
        [MONTH]: () => json(200, spend),
        'GET /stats/ai-spend/forecast': () => json(200, bare),
      },
    });
    const chart = await screen.findByRole('region', {
      name: 'Cumulative spend against the budget',
    });
    await waitFor(() => {
      expect(chart.querySelector('[data-forecast]')).not.toBeNull();
    });
    expect(chart.querySelector('[data-budget]')).toBeNull();
    expect(chart.querySelector('[data-forecast] path.fill-accent\\/15')).toBeNull();
    expect(chart).toHaveTextContent('ActualForecast');
    expect(chart).not.toHaveTextContent('Forecast range');
    expect(chart).not.toHaveTextContent('Budget');
  });

  it('REQ-418: the window lives in the URL and a new window reads once more', async () => {
    const user = userEvent.setup();
    const { calls } = renderSignedIn({
      hash: '#/ai/usage',
      routes: { ...ON, [MONTH]: () => json(200, spend), [WEEK]: () => json(200, empty) },
    });
    await pageHeading('AI usage');
    const picker = await screen.findByRole('group', { name: 'Window' });
    expect(within(picker).getByRole('button', { name: 'MTD' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await screen.findByRole('table', { name: 'Dearest runs' });
    // 90 days is over the api's 31-day cap: listed as the preview has it, but it reads nothing.
    const ninety = within(picker).getByRole('button', { name: '90d' });
    expect(ninety).toHaveAttribute('aria-disabled', 'true');
    expect(ninety).toHaveAccessibleDescription('Usage reads at most 31 days at a time.');
    await user.click(ninety);
    expect(window.location.hash).toBe('#/ai/usage');
    await user.click(within(picker).getByRole('button', { name: '7d' }));
    await waitFor(() => {
      expect(window.location.hash).toBe('#/ai/usage?range=7d');
    });
    expect(await screen.findByText('No AI spend in this window')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Download CSV' })).not.toBeInTheDocument();
    expect(spendCalls(calls)).toEqual([MONTH.slice(4), WEEK.slice(4)]);
  });

  it('REQ-418: an unknown window in the URL falls back to the month to date', async () => {
    const { calls } = renderSignedIn({
      hash: '#/ai/usage?range=90d',
      routes: { ...ON, [MONTH]: () => json(200, spend) },
    });
    const picker = await screen.findByRole('group', { name: 'Window' });
    expect(within(picker).getByRole('button', { name: 'MTD' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await screen.findByRole('table', { name: 'Dearest runs' });
    expect(spendCalls(calls)).toEqual([MONTH.slice(4)]);
  });

  it('REQ-418: a cut list says the rows may not add up to the total', async () => {
    const many: AiSpend = {
      ...spend,
      total: { ...spend.total, calls: 101 },
      workflows: Array.from({ length: 100 }, (_, i) => ({
        ...zero,
        workflow_id: `wf_${String(i)}`,
        calls: 1,
      })),
    };
    renderSignedIn({ hash: '#/ai/usage', routes: { ...ON, [MONTH]: () => json(200, many) } });
    expect(
      await screen.findByText(/Only the dearest 100 workflows are listed/),
    ).toBeInTheDocument();
  });

  it('REQ-418: Download CSV saves the totals, workflows and runs as one file named for the window', async () => {
    const user = userEvent.setup();
    const blobs: Blob[] = [];
    const create = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return 'blob:usage';
    });
    const revoke = vi.fn();
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      names.push(this.download);
    });
    renderSignedIn({ hash: '#/ai/usage', routes: { ...ON, [MONTH]: () => json(200, spend) } });
    await pageHeading('AI usage');
    await user.click(await screen.findByRole('button', { name: 'Download CSV' }));
    expect(names).toEqual(['ai-usage-mtd-2026-12-06.csv']);
    expect(blobs).toHaveLength(1);
    const csv = await blobs[0]?.text();
    expect(csv?.split('\r\n').slice(0, 2)).toEqual([
      'level,workflow_id,run_id,calls,prompt_tokens,completion_tokens,unpriced_calls,cost_usd,from,to',
      'total,,,4,1200,300,1,3.000000,2026-11-06T12:00:00.000000Z,2026-12-06T12:00:00.000000Z',
    ]);
    expect(csv?.split('\r\n')).toHaveLength(6);
    await waitFor(() => {
      expect(revoke).toHaveBeenCalledWith('blob:usage');
    });
  });

  it("REQ-418: a refused read says the sign-in can't read usage", async () => {
    renderSignedIn({
      hash: '#/ai/usage',
      routes: { ...ON, [MONTH]: () => apiError(403, 'forbidden', 'Forbidden') },
    });
    expect(await screen.findByText("Your sign-in can't read AI usage.")).toBeInTheDocument();
  });

  it('REQ-418: a 500 from the api shows its message and code', async () => {
    renderSignedIn({
      hash: '#/ai/usage',
      routes: { ...ON, [MONTH]: () => apiError(500, 'internal_error', 'Internal error') },
    });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Internal error');
    expect(alert).toHaveTextContent('internal_error');
  });

  it('REQ-418: the page passes axe with totals and both tables', async () => {
    renderSignedIn({ hash: '#/ai/usage', routes: { ...ON, [MONTH]: () => json(200, spend) } });
    await screen.findByRole('table', { name: 'Dearest runs' });
    // The splits too, so their captions and hidden bars are checked.
    await screen.findByRole('table', { name: 'Spend by day, UTC' });
    await userEvent.click(screen.getByRole('button', { name: 'By step' }));
    await screen.findByRole('table', { name: 'Spend by step, dearest first' });
    expect(await axeViolations(document.body)).toEqual([]);
    await userEvent.click(screen.getByRole('button', { name: 'By model' }));
    await screen.findByRole('table', { name: 'Spend by model that answered, dearest first' });
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('REQ-418: with the gateway on too, only the page you are on is the current AI link', async () => {
    const both = (): Response =>
      json(200, {
        profile: 'production',
        flags: ['RELAY_COST_LEDGER', 'RELAY_AI_GATEWAY'].map((name) => ({
          name,
          value: true,
          source: 'env',
          graded: 'forced_off',
          description: name,
        })),
      });
    renderSignedIn({
      hash: '#/ai/usage',
      routes: { 'GET /ops/flags': both, [MONTH]: () => json(200, spend) },
    });
    await pageHeading('AI usage');
    const usage = await within(mainNav()).findByRole('link', { name: 'Usage and cost' });
    expect(usage).toHaveAttribute('aria-current', 'page');
    expect(within(mainNav()).getByRole('link', { name: 'Request log' })).not.toHaveAttribute(
      'aria-current',
    );
  });

  it('REQ-418: the empty state passes axe too', async () => {
    renderSignedIn({ hash: '#/ai/usage', routes: { ...ON, [MONTH]: () => json(200, empty) } });
    await screen.findByText('No AI spend in this window');
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('REQ-256: the hidden day table sits in no scroll region, so it adds no unfocusable scroller', async () => {
    renderSignedIn({ hash: '#/ai/usage', routes: { ...ON, [MONTH]: () => json(200, spend) } });
    const byDay = await screen.findByRole('table', { name: 'Spend by day, UTC' });
    expect(byDay.closest('.visually-hidden')).not.toBeNull();
    expect(byDay.closest('.overflow-x-auto')).toBeNull();
  });

  it('REQ-418: the window is split by UTC day with quiet days as zero, by model and by step', async () => {
    const { calls } = renderSignedIn({
      hash: '#/ai/usage',
      routes: { ...ON, [MONTH]: () => json(200, spend) },
    });
    await pageHeading('AI usage');
    const byDay = await screen.findByRole('table', { name: 'Spend by day, UTC' });
    const dayRows = within(byDay).getAllByRole('row').slice(1);
    // 2026-11-06T12:00Z to 2026-12-06T12:00Z touches 31 UTC days.
    expect(dayRows).toHaveLength(31);
    const nov20 = dayRows.find(
      (r) => r.querySelector('time')?.getAttribute('datetime') === '2026-11-20',
    );
    expect(nov20).toHaveTextContent('$1.00');
    const nov21 = dayRows.find(
      (r) => r.querySelector('time')?.getAttribute('datetime') === '2026-11-21',
    );
    expect(nov21).toHaveTextContent('$0.00');
    // The bar is for the eye: the cost cell says it.
    for (const bar of byDay.querySelectorAll('svg'))
      expect(bar).toHaveAttribute('aria-hidden', 'true');
    const where = screen.getByRole('region', { name: 'Where it goes' });
    await userEvent.click(within(where).getByRole('button', { name: 'By model' }));
    const byModel = within(where).getByRole('table', {
      name: 'Spend by model that answered, dearest first',
    });
    expect(
      within(byModel)
        .getAllByRole('row')
        .slice(1)
        .map((r) => r.textContent),
    ).toEqual(['luna39002000$2.0066.6%', 'mini13001001$1.0033.3%']);
    await userEvent.click(within(where).getByRole('button', { name: 'By step' }));
    const bySteps = within(where).getByRole('table', { name: 'Spend by step, dearest first' });
    expect(within(bySteps).getByRole('link', { name: 'wf_refund' })).toHaveAttribute(
      'href',
      '#/workflows/wf_refund',
    );
    expect(within(bySteps).getByText('classify').closest('tr')).toHaveTextContent('$2.00');
    expect(calls.map((c) => c.path)).toContain(SPLIT_MONTH.slice(4));
    // Every tile with a number by day gets its day trend once the split is in.
    for (const label of ['Spend, month to date', 'Tokens'])
      expect(
        screen.getByText(label, { selector: 'dt' }).parentElement?.querySelector('svg'),
      ).not.toBeNull();
  });

  it('REQ-418: a failed split read shows its own error and retry and keeps the totals', async () => {
    const user = userEvent.setup();
    let reads = 0;
    renderSignedIn({
      hash: '#/ai/usage',
      routes: {
        ...ON,
        [MONTH]: () => json(200, spend),
        [SPLIT_MONTH]: () => {
          reads += 1;
          return reads === 1
            ? apiError(500, 'internal_error', 'Split failed')
            : json(200, breakdown);
        },
      },
    });
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Split failed');
    // Shown once, in the day panel; the model and step panels wait for the retry.
    expect(
      screen.getByRole('region', { name: 'Cumulative spend against the budget' }),
    ).toContainElement(alert);
    const where = screen.getByRole('region', { name: 'Where it goes' });
    await user.click(within(where).getByRole('button', { name: 'By step' }));
    expect(within(where).queryByRole('table', { name: 'Spend by step, dearest first' })).toBeNull();
    expect(where).toHaveTextContent('By model and by step come with the chart above.');
    expect(within(where).queryByRole('alert')).toBeNull();
    expect(screen.getByText('Spend, month to date').closest('div')).toHaveTextContent('$3.00');
    expect(screen.getByRole('table', { name: 'Dearest runs' })).toBeInTheDocument();
    await user.click(within(alert).getByRole('button'));
    expect(await screen.findByRole('table', { name: 'Spend by day, UTC' })).toBeInTheDocument();
    expect(
      within(where).getByRole('table', { name: 'Spend by step, dearest first' }),
    ).toBeInTheDocument();
    expect(reads).toBe(2);
  });

  it('REQ-418: where it goes is one panel that switches between workflow, model and step, kept across windows', async () => {
    const { calls } = renderSignedIn({
      hash: '#/ai/usage',
      routes: { ...ON, [MONTH]: () => json(200, spend), [WEEK]: () => json(200, spend) },
    });
    const where = await screen.findByRole('region', { name: 'Where it goes' });
    const group = within(where).getByRole('group', { name: 'Group by' });
    const pressed = (): string[] =>
      within(group)
        .getAllByRole('button')
        .filter((b) => b.getAttribute('aria-pressed') === 'true')
        .map((b) => b.textContent);
    expect(
      within(group)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['By workflow', 'By model', 'By step']);
    expect(pressed()).toEqual(['By workflow']);
    expect(within(where).getAllByRole('table')).toHaveLength(1);
    within(where).getByRole('table', { name: 'Spend by workflow, dearest first' });
    await screen.findByRole('table', { name: 'Spend by day, UTC' });
    await userEvent.click(within(group).getByRole('button', { name: 'By model' }));
    expect(pressed()).toEqual(['By model']);
    const byModel = within(where).getByRole('table', {
      name: 'Spend by model that answered, dearest first',
    });
    // Each cost has its bar against the dearest row, as in the preview; the figure says it.
    expect(byModel.querySelectorAll('svg[aria-hidden="true"]')).toHaveLength(2);
    expect(within(where).getAllByRole('table')).toHaveLength(1);
    // The views share one split read.
    expect(calls.filter((c) => c.path.includes('breakdown'))).toHaveLength(1);
    // The model and step panels are gone: one panel, one table at a time.
    expect(screen.queryByRole('region', { name: 'By model that answered' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'By step' })).toBeNull();
    // A new window keeps the grouping, as the preview's does.
    await userEvent.click(screen.getByRole('button', { name: '7d' }));
    expect(
      await screen.findByRole('table', { name: 'Spend by model that answered, dearest first' }),
    ).toBeInTheDocument();
  });

  it('REQ-418: no spend in the window reads no splits', async () => {
    const { calls } = renderSignedIn({
      hash: '#/ai/usage',
      routes: { ...ON, [MONTH]: () => json(200, empty) },
    });
    await screen.findByText('No AI spend in this window');
    expect(calls.map((c) => c.path).filter((p) => p.includes('breakdown'))).toEqual([]);
  });
});
