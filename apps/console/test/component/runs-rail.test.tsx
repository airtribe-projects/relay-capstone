// @vitest-environment jsdom
import '../support/dom.js';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '../support/fake-api.js';
import { runOf, summaryOf } from '../support/fixtures.js';
import { renderSignedIn } from '../support/render.js';
import { fromIdPrefix, toIdPrefix } from '../../src/components/runs-head.js';
import { heldTarget } from '../../src/components/runs-rail.js';

// The Runs rail and list head as the app preview draws them (REQ-246, D-3201, D-3202).
const failed = runOf('wf_expense_approval', {
  run_id: 'run_c21f09aa-4b1e-4c6f-9a3d-0f0e7d1b2c3a',
  status: 'failed',
});
const page = () => json(200, { runs: [summaryOf(failed)], next_cursor: null });
const filters = () => screen.getByRole('complementary', { name: 'Filters' });

describe('runs rail and list head as the app preview (REQ-246, D-3201)', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-13T12:00:00.000Z'));
    window.localStorage.clear();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('REQ-246: the status facet reads the chip words and ends in Any status, which clears it', async () => {
    const user = userEvent.setup();
    renderSignedIn({
      hash: '#/runs?status=failed',
      routes: { 'GET /runs?status=failed': page, 'GET /runs': page },
    });
    await screen.findByRole('table');
    const status = within(filters()).getByRole('group', { name: 'Status' });
    const names = within(status)
      .getAllByRole('checkbox')
      .map((c) => c.closest('label')?.textContent);
    expect(names).toEqual([
      'Queued',
      'Running',
      'Waiting for approval',
      'Succeeded',
      'Failed',
      'Cancelled',
      'Any status',
    ]);
    const any = within(status).getByRole('checkbox', { name: 'Any status' });
    expect(any).not.toBeChecked();
    await user.click(any);
    await waitFor(() => {
      expect(window.location.hash).toBe('#/runs');
    });
    expect(
      within(within(filters()).getByRole('group', { name: 'Status' })).getByRole('checkbox', {
        name: 'Any status',
      }),
    ).toBeChecked();
  });

  it('REQ-246: the list head searches by the short id the table shows, on Enter', async () => {
    const user = userEvent.setup();
    const { calls } = renderSignedIn({
      hash: '#/runs',
      routes: { 'GET /runs': page, 'GET /runs?idPrefix=run_c21f09aa': page },
    });
    await screen.findByRole('table');
    const box = screen.getByRole('textbox', { name: 'Find a run by id' });
    expect(box).toHaveAttribute('placeholder', 'Run id, e.g. c21f09aa');
    expect(screen.getByText('1 run')).toBeInTheDocument();
    await user.type(box, 'c21f09aa{Enter}');
    await waitFor(() => {
      expect(window.location.hash).toBe('#/runs?q=run_c21f09aa');
    });
    expect(calls.map((c) => c.path)).toContain('/runs?idPrefix=run_c21f09aa');
  });

  it('REQ-246: Created and Sort sit behind the Sort menu, which says when it changed the list', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/runs?sort=longest', routes: { 'GET /runs': page } });
    await screen.findByRole('table');
    expect(screen.queryByRole('combobox', { name: 'Sort' })).toBeNull();
    const trigger = screen.getByRole('button', { name: 'Sort, changed' });
    await user.click(trigger);
    const menu = await screen.findByRole('dialog', { name: 'Sort and window' });
    expect(within(menu).getByRole('combobox', { name: 'Sort' })).toHaveValue('longest');
    expect(within(menu).getByRole('combobox', { name: 'Created' })).toHaveValue('');
    // A new window remounts the list; the menu stays open with Created still in hand.
    await user.selectOptions(within(menu).getByRole('combobox', { name: 'Created' }), '30d');
    await waitFor(() => {
      expect(window.location.hash).toBe('#/runs?range=30d&sort=longest');
    });
    const again = await screen.findByRole('dialog', { name: 'Sort and window' });
    await waitFor(() => {
      expect(within(again).getByRole('combobox', { name: 'Created' })).toHaveFocus();
    });
  });

  it('REQ-246: a reopened sheet never hands focus to a control the change disabled', () => {
    const root = document.createElement('div');
    root.innerHTML =
      '<input type="checkbox" data-keep="Status:any" disabled><input type="checkbox" data-keep="Status:failed">';
    expect(heldTarget(root, 'Status:any')).toBe(true);
    expect(heldTarget(root, 'Status:failed')).toBe(
      root.querySelector('[data-keep="Status:failed"]'),
    );
  });

  it('REQ-246: a typed short id gets the run_ prefix once, and the box shows it short again', () => {
    expect(toIdPrefix('c21f09aa')).toBe('run_c21f09aa');
    expect(toIdPrefix('run_c21f')).toBe('run_c21f');
    expect(fromIdPrefix('run_c21f')).toBe('c21f');
    expect(fromIdPrefix(null)).toBe('');
  });
});
