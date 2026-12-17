// @vitest-environment jsdom
import '../support/dom.js';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { axeViolations } from '../support/axe.js';
import { json } from '../support/fake-api.js';
import { summaryFor } from '../support/fixtures.js';
import { renderSignedIn } from '../support/render.js';

const workflows = ['wf_expense_approval', 'wf_runaway', 'wf_slow_fulfillment'].map(summaryFor);
const STATS = {
  'GET /stats/workflows?hourly=true': () =>
    json(200, { from: '2026-11-28T10:00:00Z', to: '2026-11-29T10:00:00Z', workflows: [] }),
};
const ids = (): (string | null)[] =>
  within(screen.getByRole('table'))
    .getAllByRole('row')
    .slice(1)
    .map((r) => r.querySelector('.font-mono')?.textContent ?? null);
const count = (): HTMLElement => {
  const el = document.querySelector<HTMLElement>('[data-match-count]');
  if (el === null) throw new Error('no match count');
  return el;
};

describe('workflows list filter', () => {
  it('REQ-246: filtering by name or id keeps focus, narrows the rows and says how many match', async () => {
    const user = userEvent.setup();
    const { calls } = renderSignedIn({
      hash: '#/workflows',
      routes: {
        'GET /workflows?limit=50': () => json(200, { workflows, next_cursor: null }),
        ...STATS,
      },
    });
    await screen.findByRole('table');
    const box = screen.getByRole('searchbox', { name: 'Filter by name or id' });
    expect(count()).toHaveAttribute('role', 'status');
    expect(count()).toBeEmptyDOMElement();
    const before = calls.length;
    await user.type(box, 'RUN');
    expect(box).toHaveFocus();
    expect(ids()).toEqual(['wf_runaway']);
    expect(count()).toHaveTextContent('1 of 3 workflows match.');
    await user.clear(box);
    await user.type(box, 'wf_');
    expect(ids()).toHaveLength(3);
    // Filtering reads the rows already loaded: no request.
    expect(calls.slice(before).filter((c) => c.path.startsWith('/workflows'))).toEqual([]);
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('REQ-246: no match offers a clear, and with more pages the count says to load more', async () => {
    const user = userEvent.setup();
    renderSignedIn({
      hash: '#/workflows',
      routes: {
        'GET /workflows?limit=50': () => json(200, { workflows, next_cursor: 'cur_2' }),
        ...STATS,
      },
    });
    await screen.findByRole('table');
    const box = screen.getByRole('searchbox', { name: 'Filter by name or id' });
    await user.type(box, 'zzz');
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByText(/No workflow loaded so far matches “zzz”\./)).toBeInTheDocument();
    expect(count()).toHaveTextContent(
      '0 of 3 loaded workflows match. Load more to search the rest.',
    );
    await user.click(screen.getByRole('button', { name: 'Clear the filter' }));
    expect(box).toHaveValue('');
    expect(ids()).toHaveLength(3);
  });

  it('REQ-250: the status select narrows the loaded rows with the search, and Clear resets both (D-3314)', async () => {
    const user = userEvent.setup();
    const drafts = workflows.map((w, i) => (i === 1 ? { ...w, status: 'draft' as const } : w));
    renderSignedIn({
      hash: '#/workflows',
      routes: {
        'GET /workflows?limit=50': () => json(200, { workflows: drafts, next_cursor: null }),
        ...STATS,
      },
    });
    await screen.findByRole('table');
    const status = screen.getByRole('combobox', { name: 'Status' });
    await user.selectOptions(status, 'draft');
    expect(ids()).toEqual(['wf_runaway']);
    expect(count()).toHaveTextContent('1 of 3 workflows match.');
    await user.type(screen.getByRole('searchbox', { name: 'Filter by name or id' }), 'expense');
    expect(screen.queryByRole('table')).toBeNull();
    expect(
      screen.getByText(/No workflow matches “expense” with status draft\./),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear the filter' }));
    expect(status).toHaveValue('any');
    expect(ids()).toHaveLength(3);
  });

  it('REQ-250: the list has the preview’s toolbar, the ghost help icon and no tip (D-3314)', async () => {
    renderSignedIn({
      hash: '#/workflows',
      routes: {
        'GET /workflows?limit=50': () => json(200, { workflows, next_cursor: null }),
        ...STATS,
      },
    });
    const table = await screen.findByRole('table');
    const card = screen.getByRole('region', { name: 'Matching workflows' });
    expect(card).toContainElement(table);
    // The card's title is for screen readers; its bar is the toolbar.
    expect(within(card).getByRole('heading', { level: 2 })).toHaveClass('sr-only');
    expect(within(card).getByText('3 shown')).toBeVisible();
    expect(screen.queryByRole('note', { name: 'Tip' })).toBeNull();
    expect(screen.getByRole('button', { name: 'What is “Workflow”?' })).toHaveClass(
      'border-transparent',
      'bg-transparent',
    );
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((h) => h.textContent),
    ).toEqual(['Workflow', 'Status', 'Runs, 24 h', 'Success', 'p95', 'Last run']);
    expect(await axeViolations(document.body)).toEqual([]);
  });
});
