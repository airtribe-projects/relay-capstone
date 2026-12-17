// @vitest-environment jsdom
import '../support/dom.js';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Run, RunList, Stats } from '@relay/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { axeViolations } from '../support/axe.js';
import { json } from '../support/fake-api.js';
import { runOf, summaryOf } from '../support/fixtures.js';
import { renderConsole, renderSignedIn } from '../support/render.js';

const NOW = new Date('2026-11-30T12:00:00.000Z');

beforeEach(() => {
  // Only Date: user-event and React Query keep real timers.
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  window.localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
});

const page = (runs: Run[], next: string | null = null): RunList => ({
  runs: runs.map(summaryOf),
  next_cursor: next,
});

const fast = runOf('wf_expense_approval', {
  run_id: 'run_fast',
  status: 'succeeded',
  trigger_type: 'manual',
  duration_ms: 1_200,
});
const slow = runOf('wf_runaway', {
  run_id: 'run_slow',
  status: 'failed',
  error: { code: 'max_steps_exceeded', message: 'too many steps' },
  duration_ms: 95_000,
});
const open = runOf('wf_runaway', { run_id: 'run_open', status: 'running' });

const BY_STATUS = {
  queued: 0,
  running: 1,
  waiting_approval: 0,
  succeeded: 7,
  failed: 3,
  cancelled: 0,
};
const stats = (from: string): Stats => ({
  from,
  to: NOW.toISOString(),
  bucket: 'hour',
  runs: { total: 11, by_status: BY_STATUS, by_trigger: { manual: 4, webhook: 7 } },
  success_rate: 0.7,
  duration_ms: { p50: 1_000, p95: 90_000 },
  ai_tokens_used: 0,
  approvals_pending: 0,
  series: [],
});

const DAY_AGO = new Date(NOW.getTime() - 86_400_000).toISOString();
const enc = encodeURIComponent;

const filters = () => screen.getByRole('complementary', { name: 'Filters' });
const bodyRows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1);
const paths = (calls: { path: string }[]) => calls.map((c) => c.path);
// Created and Sort sit behind the list head's Sort menu (D-3201).
const openSort = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: /^Sort/ }));
};

describe('runs list v2', () => {
  it('REQ-246: a signed-in session gets facets, search, range and sort, and the first call is still /runs', async () => {
    const user = userEvent.setup();
    const { calls } = renderSignedIn({
      hash: '#/runs',
      routes: { 'GET /runs': () => json(200, page([fast, slow])) },
    });
    await screen.findByRole('table');
    expect(within(filters()).getByRole('group', { name: 'Status' })).toBeInTheDocument();
    expect(within(filters()).getByRole('radio', { name: 'Any' })).toBeChecked();
    expect(screen.getByRole('textbox', { name: 'Find a run by id' })).toBeInTheDocument();
    await openSort(user);
    expect(screen.getByRole('combobox', { name: 'Created' })).toHaveValue('');
    expect(screen.getByRole('combobox', { name: 'Sort' })).toHaveValue('newest');
    expect(within(filters()).getByText(/^Counts need a time range\./)).toBeInTheDocument();
    expect(paths(calls).filter((p) => p.startsWith('/runs'))).toEqual(['/runs']);
    expect(paths(calls).some((p) => p.startsWith('/stats'))).toBe(false);
    const [first] = bodyRows();
    expect(first).toHaveTextContent('Expense approval');
    expect(first).toHaveTextContent('manual');
    expect(first).toHaveTextContent('1.2 s');
    expect(bodyRows()[1]).toHaveTextContent('max_steps_exceeded');
  });

  it('REQ-246: on a phone the facets open in a sheet from a Filters button that counts what is on (D-3202)', async () => {
    const user = userEvent.setup();
    renderSignedIn({
      hash: '#/runs?status=failed&trigger=webhook',
      routes: {
        'GET /runs?status=failed&trigger=webhook': () => json(200, page([slow])),
        'GET /runs?trigger=webhook': () => json(200, page([slow])),
      },
    });
    await screen.findByRole('table');
    const toggle = within(filters()).getByRole('button', { name: 'Filters, 2 on' });
    // The button shows only in a narrow container; wide, the facets stay in the page.
    expect(toggle).toHaveClass('@2xl:hidden');
    const inline = within(filters()).getByRole('group', { name: 'Status' }).parentElement;
    expect(inline).toHaveClass('@max-2xl:hidden');
    await user.click(toggle);
    const sheet = await screen.findByRole('dialog', { name: 'Filters' });
    // One copy of the facets at a time: the sheet's.
    expect(screen.getAllByRole('group', { name: 'Status' })).toHaveLength(1);
    await user.click(within(sheet).getByRole('checkbox', { name: 'Failed' }));
    await waitFor(() => {
      expect(window.location.hash).toBe('#/runs?trigger=webhook');
    });
    // The list remounts for the new filters; the sheet stays open on the box just ticked.
    const again = await screen.findByRole('dialog', { name: 'Filters' });
    await waitFor(() => {
      expect(within(again).getByRole('checkbox', { name: 'Failed' })).toHaveFocus();
    });
    await user.click(within(again).getByRole('button', { name: 'Show runs' }));
    expect(screen.queryByRole('dialog', { name: 'Filters' })).toBeNull();
    await waitFor(() => {
      expect(within(filters()).getByRole('button', { name: /^Filters/ })).toHaveFocus();
    });
  });

  it('REQ-246: a token tab keeps the v1 list, with no facets and no counts call', async () => {
    const { calls } = renderConsole({
      hash: '#/runs',
      routes: { 'GET /runs': () => json(200, page([fast])) },
    });
    await screen.findByRole('table');
    expect(screen.queryByRole('complementary', { name: 'Filters' })).not.toBeInTheDocument();
    expect(screen.queryByRole('search')).not.toBeInTheDocument();
    expect(paths(calls)).toEqual(['/runs']);
  });

  it('REQ-246: a status facet goes into the URL and the list call', async () => {
    const user = userEvent.setup();
    const { calls } = renderSignedIn({
      hash: '#/runs',
      routes: {
        'GET /runs': () => json(200, page([fast, slow])),
        'GET /runs?status=failed': () => json(200, page([slow])),
        'GET /runs?status=succeeded%2Cfailed': () => json(200, page([fast, slow])),
      },
    });
    await screen.findByRole('table');
    await user.click(within(filters()).getByRole('checkbox', { name: 'Failed' }));
    await waitFor(() => {
      expect(bodyRows()).toHaveLength(1);
    });
    expect(window.location.hash).toBe('#/runs?status=failed');
    expect(paths(calls)).toContain('/runs?status=failed');
    await user.click(within(filters()).getByRole('checkbox', { name: 'Succeeded' }));
    // Kept in the facet's order, whatever order they were ticked in.
    await waitFor(() => {
      expect(window.location.hash).toBe('#/runs?status=succeeded%2Cfailed');
    });
    expect(await screen.findByRole('link', { name: 'run_fast' })).toBeInTheDocument();
  });

  it('REQ-246: a link with filters opens with them set and sends each one', async () => {
    const user = userEvent.setup();
    const { calls } = renderSignedIn({
      hash: '#/runs?status=failed,bogus&trigger=webhook&q=run_s&sort=longest',
      routes: {
        'GET /runs?status=failed&trigger=webhook&idPrefix=run_s': () => json(200, page([slow])),
      },
    });
    await screen.findByRole('table');
    expect(within(filters()).getByRole('checkbox', { name: 'Failed' })).toBeChecked();
    expect(within(filters()).getByRole('radio', { name: 'webhook' })).toBeChecked();
    // The box shows the short id, as the table does; the search adds `run_` back (D-3201).
    expect(screen.getByRole('textbox', { name: 'Find a run by id' })).toHaveValue('s');
    await openSort(user);
    expect(screen.getByRole('combobox', { name: 'Sort' })).toHaveValue('longest');
    expect(paths(calls)).toContain('/runs?status=failed&trigger=webhook&idPrefix=run_s');
  });

  it('REQ-246: the id search sends idPrefix, and a character the api refuses sends nothing', async () => {
    const user = userEvent.setup();
    const { calls } = renderSignedIn({
      hash: '#/runs',
      routes: {
        'GET /runs': () => json(200, page([fast, slow])),
        'GET /runs?idPrefix=run_sl': () => json(200, page([slow])),
      },
    });
    await screen.findByRole('table');
    const box = screen.getByRole('textbox', { name: 'Find a run by id' });
    await user.type(box, 'run sl{Enter}');
    expect(box).toHaveAttribute('aria-invalid', 'true');
    expect(box).toHaveAccessibleDescription('Use letters, digits, _ or - only.');
    expect(window.location.hash).toBe('#/runs');
    await user.clear(box);
    await user.type(box, 'run_sl{Enter}');
    await waitFor(() => {
      expect(bodyRows()).toHaveLength(1);
    });
    expect(window.location.hash).toBe('#/runs?q=run_sl');
    expect(paths(calls)).toContain('/runs?idPrefix=run_sl');
  });

  it('REQ-246: a time range sends createdFrom and shows each facet count from /stats', async () => {
    const user = userEvent.setup();
    const { calls } = renderSignedIn({
      hash: '#/runs',
      routes: {
        'GET /runs': () => json(200, page([fast, slow])),
        [`GET /runs?createdFrom=${enc(DAY_AGO)}`]: () => json(200, page([fast, slow])),
        [`GET /stats?from=${enc(DAY_AGO)}`]: () => json(200, stats(DAY_AGO)),
      },
    });
    await screen.findByRole('table');
    await openSort(user);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Created' }), '24h');
    expect(await within(filters()).findByRole('checkbox', { name: 'Failed, 3' })).toBeVisible();
    expect(within(filters()).getByRole('radio', { name: 'webhook, 7' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'Counts: every run created in the last 24 hours. Scheduled runs have no count yet.',
      ),
    ).toBeInTheDocument();
    expect(window.location.hash).toBe('#/runs?range=24h');
    expect(paths(calls)).toContain(`/runs?createdFrom=${enc(DAY_AGO)}`);
  });

  it('REQ-246: with a range the page eyebrow counts the runs in it, as the app preview does (D-2351)', async () => {
    renderSignedIn({
      hash: '#/runs?range=24h',
      routes: {
        [`GET /runs?createdFrom=${enc(DAY_AGO)}`]: () => json(200, page([fast, slow])),
        [`GET /stats?from=${enc(DAY_AGO)}`]: () => json(200, stats(DAY_AGO)),
      },
    });
    expect(await screen.findByText('11 runs in the last 24 hours')).toBeInTheDocument();
    // Status first, then the run, as in the preview; the run link is still each row's first link.
    const heads = within(screen.getByRole('table')).getAllByRole('columnheader');
    expect(heads.map((h) => h.textContent)).toEqual([
      'Status',
      'Run',
      'Workflow',
      // When the run started, as the preview's table says it (D-3200).
      'Started',
      'Duration',
      'Trigger',
      // Production rows say how far each run got (REQ-227, D-2360).
      'Steps',
    ]);
    expect(screen.getByRole('heading', { level: 2, name: 'Matching runs' })).toBeInTheDocument();
    expect(screen.getByText('2 runs')).toBeInTheDocument();
  });

  it('REQ-246: the eyebrow says one run in the last hour, and an empty list still shows 0 shown', async () => {
    const HOUR_AGO = new Date(NOW.getTime() - 3_600_000).toISOString();
    const one = stats(HOUR_AGO);
    renderSignedIn({
      hash: '#/runs?range=1h',
      routes: {
        [`GET /runs?createdFrom=${enc(HOUR_AGO)}`]: () => json(200, page([])),
        [`GET /stats?from=${enc(HOUR_AGO)}`]: () =>
          json(200, { ...one, runs: { ...one.runs, total: 1 } }),
      },
    });
    expect(await screen.findByText('1 run in the last hour')).toBeInTheDocument();
    expect(screen.getByText('0 runs')).toBeInTheDocument();
  });

  it('REQ-246: with no range, one press counts the last 24 hours (#662)', async () => {
    const user = userEvent.setup();
    renderSignedIn({
      hash: '#/runs',
      routes: {
        'GET /runs': () => json(200, page([fast, slow])),
        [`GET /runs?createdFrom=${enc(DAY_AGO)}`]: () => json(200, page([fast, slow])),
        [`GET /stats?from=${enc(DAY_AGO)}`]: () => json(200, stats(DAY_AGO)),
      },
    });
    await screen.findByRole('table');
    await user.click(within(filters()).getByRole('button', { name: 'Count the last 24 hours' }));
    expect(await within(filters()).findByRole('checkbox', { name: 'Failed, 3' })).toBeVisible();
    await openSort(user);
    expect(screen.getByRole('combobox', { name: 'Created' })).toHaveValue('24h');
    expect(window.location.hash).toBe('#/runs?range=24h');
  });

  it('REQ-246: one workflow’s list leaves the counts out, since /stats counts every workflow', async () => {
    const { calls } = renderSignedIn({
      hash: '#/runs?workflowId=wf_runaway&range=24h',
      routes: {
        [`GET /runs?workflowId=wf_runaway&createdFrom=${enc(DAY_AGO)}`]: () =>
          json(200, page([slow])),
      },
    });
    await screen.findByRole('table');
    expect(screen.getByRole('heading', { name: 'Runs of wf_runaway' })).toBeInTheDocument();
    expect(
      screen.getByText('Counts cover every workflow, so they are left out here.'),
    ).toBeInTheDocument();
    expect(paths(calls).some((p) => p.startsWith('/stats'))).toBe(false);
  });

  it('REQ-246: longest first sorts the loaded runs by duration, unfinished last', async () => {
    const user = userEvent.setup();
    renderSignedIn({
      hash: '#/runs',
      routes: { 'GET /runs': () => json(200, page([open, fast, slow])) },
    });
    await screen.findByRole('table');
    await openSort(user);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Sort' }), 'longest');
    await waitFor(() => {
      expect(bodyRows().map((r) => r.querySelector('a')?.title)).toEqual([
        'run_slow',
        'run_fast',
        'run_open',
      ]);
    });
    expect(screen.getByRole('table')).toHaveAccessibleName(
      'Runs, longest first among the 3 loaded',
    );
    expect(window.location.hash).toBe('#/runs?sort=longest');
  });

  it('REQ-366: no runs at all teaches what a run is and points to the workflows to start one', async () => {
    const user = userEvent.setup();
    renderSignedIn({
      hash: '#/runs',
      routes: {
        'GET /runs': () => json(200, page([])),
        'GET /workflows?limit=50': () => json(200, { workflows: [], next_cursor: null }),
        'GET /stats/workflows?hourly=true': () =>
          json(200, { from: DAY_AGO, to: NOW.toISOString(), workflows: [] }),
      },
    });
    const empty = await screen.findByRole('region', { name: 'No runs yet' });
    expect(empty).toHaveTextContent(
      'One go through a workflow, from the trigger to the last step.',
    );
    expect(within(empty).getAllByRole('link')).toHaveLength(2);
    expect(
      within(empty)
        .getByRole('link', { name: /How a run moves/ })
        .getAttribute('href'),
    ).toBe('https://github.com/geopjinfo/relay/wiki#how-a-run-moves');
    expect(await axeViolations(empty)).toEqual([]);
    await user.click(within(empty).getByRole('link', { name: 'Go to workflows' }));
    expect(window.location.hash).toBe('#/workflows');
  });

  it('REQ-366: one workflow with no runs says so and links that workflow, not the workspace lesson', async () => {
    renderSignedIn({
      hash: '#/runs?workflowId=wf_runaway',
      routes: { 'GET /runs?workflowId=wf_runaway': () => json(200, page([])) },
    });
    const empty = await screen.findByRole('region', { name: 'No runs of this workflow yet' });
    expect(within(empty).getByRole('link', { name: 'Open the workflow' })).toHaveAttribute(
      'href',
      '#/workflows/wf_runaway',
    );
    expect(screen.queryByRole('region', { name: 'No runs yet' })).toBeNull();
  });

  it('REQ-246: no match shows a named empty state whose action clears the filters', async () => {
    const user = userEvent.setup();
    renderSignedIn({
      hash: '#/runs?status=cancelled',
      routes: {
        'GET /runs?status=cancelled': () => json(200, page([])),
        'GET /runs': () => json(200, page([fast])),
      },
    });
    const empty = await screen.findByRole('region', { name: 'No matching runs' });
    await user.click(within(empty).getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByRole('link', { name: 'run_fast' })).toBeInTheDocument();
    expect(window.location.hash).toBe('#/runs');
  });

  it('REQ-246: a saved view keeps the filters as a link, in this browser, until deleted', async () => {
    const user = userEvent.setup();
    const first = renderSignedIn({
      hash: '#/runs?status=failed',
      routes: { 'GET /runs?status=failed': () => json(200, page([slow])) },
    });
    await screen.findByRole('table');
    const views = screen.getByRole('region', { name: 'Saved views' });
    await user.type(within(views).getByRole('textbox', { name: 'View name' }), 'Failures');
    await user.click(within(views).getByRole('button', { name: 'Save' }));
    expect(within(views).getByRole('link', { name: 'Failures' })).toHaveAttribute(
      'href',
      '#/runs?status=failed',
    );
    first.unmount();

    renderSignedIn({ hash: '#/runs', routes: { 'GET /runs': () => json(200, page([fast])) } });
    await screen.findByRole('table');
    const again = screen.getByRole('region', { name: 'Saved views' });
    expect(within(again).getByRole('link', { name: 'Failures' })).toBeInTheDocument();
    // Nothing filtered, so nothing to save.
    expect(within(again).getByRole('button', { name: 'Save' })).toBeDisabled();
    await user.click(within(again).getByRole('button', { name: 'Delete view Failures' }));
    expect(within(again).queryByRole('link', { name: 'Failures' })).not.toBeInTheDocument();
    expect(window.localStorage.getItem('relay.views.runs')).toBe('[]');
  });

  it('REQ-246: load more keeps the filters, and changing the sort keeps the loaded pages and the window', async () => {
    const user = userEvent.setup();
    const filtered = `status=failed&createdFrom=${enc(DAY_AGO)}`;
    const { calls } = renderSignedIn({
      hash: '#/runs?status=failed&range=24h',
      routes: {
        [`GET /runs?${filtered}`]: () => json(200, page([fast, slow], 'c1')),
        [`GET /runs?${filtered}&cursor=c1`]: () =>
          json(200, page([runOf('wf_runaway', { run_id: 'run_mid', duration_ms: 30_000 })])),
        [`GET /stats?from=${enc(DAY_AGO)}`]: () => json(200, stats(DAY_AGO)),
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByRole('link', { name: 'run_mid' })).toBeInTheDocument();
    expect(paths(calls)).toContain(`/runs?${filtered}&cursor=c1`);

    // An hour later, sorting must neither drop the loaded page nor move the window.
    vi.setSystemTime(new Date(NOW.getTime() + 3_600_000));
    await openSort(user);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Sort' }), 'longest');
    await waitFor(() => {
      expect(bodyRows().map((r) => r.querySelector('a')?.title)).toEqual([
        'run_slow',
        'run_mid',
        'run_fast',
      ]);
    });
    const froms = paths(calls)
      .filter((p) => p.startsWith('/runs'))
      .map((p) => new URLSearchParams(p.split('?')[1]).get('createdFrom'));
    expect(new Set(froms)).toEqual(new Set([DAY_AGO]));
  });

  it('REQ-246: clear filters keeps the workflow and the sort', async () => {
    const user = userEvent.setup();
    renderSignedIn({
      hash: '#/runs?workflowId=wf_runaway&status=failed&sort=longest',
      routes: {
        'GET /runs?workflowId=wf_runaway&status=failed': () => json(200, page([slow])),
        'GET /runs?workflowId=wf_runaway': () => json(200, page([slow, open])),
      },
    });
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByRole('link', { name: 'run_open' })).toBeInTheDocument();
    expect(window.location.hash).toBe('#/runs?workflowId=wf_runaway&sort=longest');
  });

  it('REQ-246: saved views survive bad storage: one per name, at most 20, junk skipped', async () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ name: `v${String(i)}`, query: '?q=x' }));
    window.localStorage.setItem(
      'relay.views.runs',
      JSON.stringify([
        { name: 'Dup', query: '?status=failed' },
        { name: 'Dup', query: '?status=queued' },
        5,
        { name: 1, query: '?q=a' },
        ...many,
      ]),
    );
    const first = renderSignedIn({
      hash: '#/runs',
      routes: { 'GET /runs': () => json(200, page([fast])) },
    });
    await screen.findByRole('table');
    const views = screen.getByRole('region', { name: 'Saved views' });
    expect(within(views).getAllByRole('link')).toHaveLength(20);
    expect(within(views).getByRole('link', { name: 'Dup' })).toHaveAttribute(
      'href',
      '#/runs?status=failed',
    );
    first.unmount();

    window.localStorage.setItem('relay.views.runs', '{not json');
    renderSignedIn({ hash: '#/runs', routes: { 'GET /runs': () => json(200, page([fast])) } });
    await screen.findByRole('table');
    expect(
      within(screen.getByRole('region', { name: 'Saved views' })).queryAllByRole('link'),
    ).toEqual([]);
  });

  it('REQ-246: a failed counts call says counts are unavailable and keeps the list', async () => {
    renderSignedIn({
      hash: '#/runs?range=24h',
      routes: {
        [`GET /runs?createdFrom=${enc(DAY_AGO)}`]: () => json(200, page([fast])),
      },
    });
    expect(await screen.findByText('Counts are unavailable right now.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'run_fast' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('REQ-246, REQ-256: the filtered list has no axe violations', async () => {
    renderSignedIn({
      hash: '#/runs?range=24h',
      routes: {
        [`GET /runs?createdFrom=${enc(DAY_AGO)}`]: () => json(200, page([fast, slow], 'c1')),
        [`GET /stats?from=${enc(DAY_AGO)}`]: () => json(200, stats(DAY_AGO)),
      },
    });
    await screen.findByRole('table');
    await within(filters()).findByRole('checkbox', { name: 'Failed, 3' });
    expect(await axeViolations(document.body)).toEqual([]);
  });
});
