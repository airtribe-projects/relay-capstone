// @vitest-environment jsdom
import '../support/dom.js';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Approval } from '@relay/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { json } from '../support/fake-api.js';
import { runOf } from '../support/fixtures.js';
import { pageHeading, renderSignedIn } from '../support/render.js';

const NOW = new Date('2026-11-30T12:00:00.000Z');
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

function approval(id: string, createdAt: string, over: Partial<Approval> = {}): Approval {
  return {
    id,
    run_id: `run_${id}`,
    workflow_id: 'wf_expense_approval',
    node_id: 'finance_gate',
    step_seq: 2,
    message: `Expense needs approval (${id})`,
    status: 'pending',
    decided_by: null,
    decided_at: null,
    created_at: createdAt,
    ...over,
  };
}

const PENDING = '/approvals?status=pending&limit=50';
const oldest = approval('apr_old', '2026-11-30T11:00:00.000Z');
const newer = approval('apr_new', '2026-11-30T11:50:00.000Z');

function routes(rows: Approval[], next: string | null = null) {
  return {
    [`GET ${PENDING}`]: () => json(200, { approvals: rows, next_cursor: next }),
    'GET /runs/run_apr_old?steps=summary': () =>
      json(200, { ...runOf('wf_expense_approval', { run_id: 'run_apr_old' }), steps: [] }),
    'GET /runs/run_apr_new?steps=summary': () =>
      json(200, { ...runOf('wf_expense_approval', { run_id: 'run_apr_new' }), steps: [] }),
  };
}

const row = (id: string) => {
  const el = document.querySelector<HTMLElement>(`[data-approval-link="${id}"]`);
  if (el === null) throw new Error(`no row ${id}`);
  return el;
};

// The app preview's inbox opens the oldest waiting approval by itself (D-3190, superseding the
// pick prompt of D-1987's REQ-302 pass); Decided still asks which one to open.
describe('approvals inbox opens the oldest', () => {
  it('REQ-247: Pending opens the oldest approval on arrival and leaves focus where the route put it', async () => {
    renderSignedIn({ hash: '#/approvals', routes: routes([oldest, newer]) });
    await pageHeading('Approvals');
    const opened = await screen.findByRole('complementary', { name: 'Approval apr_old' });
    expect(opened).toBeVisible();
    expect(row('apr_old')).toHaveAttribute('aria-current', 'true');
    expect(row('apr_new')).not.toHaveAttribute('aria-current');
    // Arriving doesn't move focus into the pane: it stays where the route put it.
    expect(opened.contains(document.activeElement)).toBe(false);
    expect(document.querySelector('[data-approval-prompt]')).toBeNull();
    // Closing would only open it again, so Pending offers no Close; the phone card stays a link.
    const pane = screen.getByRole('complementary', { name: 'Approval apr_old' });
    expect(within(pane).queryByRole('link', { name: 'Close' })).not.toBeInTheDocument();
    expect(within(pane).getByRole('link', { name: 'Phone view' })).toHaveAttribute(
      'href',
      '#/approve/apr_old',
    );
    // Nothing is written to the address: Back still leaves the page in one step.
    expect(window.location.hash).toBe('#/approvals');
  });

  it('REQ-247: the page head counts what waits, with a plus past the first page', async () => {
    renderSignedIn({ hash: '#/approvals', routes: routes([oldest, newer], 'cur_2') });
    await screen.findByRole('list', { name: /^Pending/ });
    expect(await screen.findByText('2+ waiting')).toBeVisible();
  });

  it('REQ-247: picking another row opens it and moves focus to it', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/approvals', routes: routes([oldest, newer]) });
    await screen.findByRole('complementary', { name: 'Approval apr_old' });
    await user.click(row('apr_new'));
    const pane = await screen.findByRole('complementary', { name: 'Approval apr_new' });
    expect(row('apr_new')).toHaveAttribute('aria-current', 'true');
    expect(pane.contains(document.activeElement)).toBe(true);
  });

  it('REQ-247: Decided still asks which approval to open', async () => {
    renderSignedIn({
      hash: '#/approvals?tab=decided',
      routes: {
        'GET /approvals?limit=50': () =>
          json(200, {
            approvals: [
              approval('apr_done', '2026-11-30T11:00:00.000Z', {
                status: 'approved',
                decided_by: 'usr_2',
                decided_at: '2026-11-30T11:30:00.000Z',
              }),
            ],
            next_cursor: null,
          }),
      },
    });
    await screen.findByRole('list', { name: /^Decided/ });
    expect(screen.getByText('Pick an approval to see its message and context.')).toBeVisible();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });
});
