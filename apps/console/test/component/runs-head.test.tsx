// @vitest-environment jsdom
import '../support/dom.js';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '../support/fake-api.js';
import { runOf, summaryOf } from '../support/fixtures.js';
import { renderSignedIn } from '../support/render.js';
import { StatusChip } from '../../src/components/status-chip.js';

// The Runs head and table as the app preview draws them (REQ-246, D-3200).
const NOW = new Date('2026-12-13T12:00:00.000Z');
const HOUR_AGO = new Date(NOW.getTime() - 3_600_000).toISOString();
const enc = encodeURIComponent;

const failed = runOf('wf_expense_approval', {
  run_id: 'run_c21f09aa-4b1e-4c6f-9a3d-0f0e7d1b2c3a',
  status: 'failed',
  error: { code: 'max_steps_exceeded', message: 'too many steps' },
  started_at: new Date(NOW.getTime() - 240_000).toISOString(),
  duration_ms: 3_000,
});
const cancelled = runOf('wf_expense_approval', {
  run_id: 'run_77b0e3c1',
  status: 'cancelled',
  error: { code: 'rejected', message: 'rejected by a person' },
  duration_ms: 1_000,
});
const page = (runs = [failed, cancelled]) =>
  json(200, { runs: runs.map(summaryOf), next_cursor: null });
const bodyRows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1);

describe('runs head and table as the app preview (REQ-246, D-3200)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    window.localStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('REQ-246: the head switches the window with 1h / 24h / 7d and saves the filters as a view', async () => {
    const user = userEvent.setup();
    renderSignedIn({
      hash: '#/runs',
      routes: {
        'GET /runs': () => page(),
        [`GET /runs?createdFrom=${enc(HOUR_AGO)}`]: () => page(),
        [`GET /stats?from=${enc(HOUR_AGO)}`]: () => json(500, { error: 'down' }),
      },
    });
    await screen.findByRole('table');
    const range = screen.getByRole('group', { name: 'Range' });
    expect(
      within(range)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['1h', '24h', '7d']);
    // An unfiltered list is the page itself, so there is nothing to save yet.
    const save = screen.getByRole('button', { name: 'Save view' });
    expect(save).toHaveAttribute('aria-disabled', 'true');
    expect(save).toHaveAccessibleDescription('Filter the list first.');
    await user.click(within(range).getByRole('button', { name: '1h' }));
    await waitFor(() => {
      expect(window.location.hash).toBe('#/runs?range=1h');
    });
    expect(
      within(screen.getByRole('group', { name: 'Range' })).getByRole('button', { name: '1h' }),
    ).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: 'Save view' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Save this view' });
    await user.type(within(dialog).getByRole('textbox', { name: 'View name' }), 'Last hour');
    await user.click(within(dialog).getByRole('button', { name: 'Save view' }));
    const saved = screen.getByRole('region', { name: 'Saved views' });
    expect(await within(saved).findByRole('link', { name: 'Last hour' })).toHaveAttribute(
      'href',
      '#/runs?range=1h',
    );
  });

  it('REQ-246: a row shows the short id, the workflow name, how long ago it started, and the error code only when failed', async () => {
    renderSignedIn({ hash: '#/runs', routes: { 'GET /runs': () => page() } });
    await screen.findByRole('table');
    const [first, second] = bodyRows();
    if (first === undefined || second === undefined) throw new Error('two rows expected');
    const link = within(first).getByRole('link', { name: failed.run_id });
    expect(link).toHaveTextContent('c21f09aa');
    expect(link).toHaveAttribute('title', failed.run_id);
    expect(within(first).queryByRole('button', { name: /^Copy/ })).not.toBeInTheDocument();
    expect(first).toHaveTextContent('max_steps_exceeded');
    expect(first.querySelector('time')).toHaveTextContent(/4 min/);
    // A cancelled run's error is on its page, not in the list (D-3200).
    expect(second).not.toHaveTextContent('rejected');
  });

  it('REQ-246, REQ-352: the table chip is a square dot before the words, and only a running dot blinks', () => {
    const dot = (): Element | null => document.querySelector('.status-badge [aria-hidden]');
    const { rerender } = render(<StatusChip status="running" mark="dot" labelled />);
    expect(screen.getByText('Running')).toBeInTheDocument();
    expect(dot()).toHaveClass('size-1.5', 'bg-current');
    expect(dot()?.getAttribute('class')).toMatch(/animate-\[pulse/);
    // Cut motion holds it still (REQ-352).
    expect(dot()).toHaveClass('motion-cut:animate-none');
    expect(document.querySelector('.status-badge svg')).toBeNull();
    rerender(<StatusChip status="failed" mark="dot" labelled />);
    expect(dot()?.getAttribute('class')).not.toMatch(/animate-/);
  });

  it('REQ-246: a plain click anywhere on a row opens its run', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/runs', routes: { 'GET /runs': () => page() } });
    await screen.findByRole('table');
    const [first] = bodyRows();
    if (first === undefined) throw new Error('a row expected');
    // A modified click is for a new tab, which only the id link offers.
    await user.keyboard('{Control>}');
    await user.click(within(first).getByText('Expense approval'));
    await user.keyboard('{/Control}');
    expect(window.location.hash).toBe('#/runs');
    await user.click(within(first).getByText('Expense approval'));
    expect(window.location.hash).toBe(`#/runs/${failed.run_id}`);
  });

  it('REQ-246: with failure routing on, the views end in a link to failures grouped by error', async () => {
    renderSignedIn({
      hash: '#/runs?trigger=manual',
      routes: {
        'GET /ops/flags': () =>
          json(200, {
            profile: 'production',
            flags: [
              {
                name: 'RELAY_FAILURE_ROUTING',
                value: true,
                source: 'env',
                graded: 'forced_off',
                description: 'RELAY_FAILURE_ROUTING',
              },
            ],
          }),
        'GET /runs?trigger=manual': () => page(),
      },
    });
    await screen.findByRole('table');
    const views = screen.getByRole('group', { name: 'Views' });
    expect(
      await within(views).findByRole('link', { name: 'Failures grouped by error' }),
    ).toHaveAttribute('href', '#/runs?status=failed&range=24h');
  });

  it('REQ-246: without failure routing there is no grouped failures link', async () => {
    renderSignedIn({ hash: '#/runs', routes: { 'GET /runs': () => page() } });
    await screen.findByRole('table');
    expect(screen.queryByRole('link', { name: 'Failures grouped by error' })).toBeNull();
  });
});
