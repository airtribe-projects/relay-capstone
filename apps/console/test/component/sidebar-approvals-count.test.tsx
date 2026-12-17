// @vitest-environment jsdom
import '../support/dom.js';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Approval, ApprovalPage } from '@relay/contract';
import { describe, expect, it } from 'vitest';
import { json, type Recorded } from '../support/fake-api.js';
import { renderConsole, renderSignedIn } from '../support/render.js';

const PENDING = '/approvals?status=pending&limit=50';

function approval(id: string): Approval {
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
    created_at: '2026-11-30T11:00:00.000Z',
  };
}

const page = (approvals: Approval[], next: string | null = null): ApprovalPage => ({
  approvals,
  next_cursor: next,
});

const pendingReads = (calls: Recorded[]) => calls.filter((c) => c.path === PENDING);
const mainNav = () => screen.findByRole('navigation', { name: 'Main' });

describe('sidebar approvals count', () => {
  it('REQ-241, REQ-247: the Approvals item shows how many approvals wait, read from the inbox’s first page', async () => {
    const { calls } = renderSignedIn({
      hash: '#/runs',
      routes: {
        [`GET ${PENDING}`]: () =>
          json(200, page([approval('apr_1'), approval('apr_2'), approval('apr_3')])),
      },
    });
    const link = await within(await mainNav()).findByRole('link', { name: 'Approvals, 3 waiting' });
    const badge = link.querySelector('[data-nav-count]');
    expect(badge).toHaveTextContent('3');
    expect(badge).toHaveClass('ml-auto', 'font-mono', 'bg-warning-subtle', 'text-warning-text');
    expect(pendingReads(calls)).toHaveLength(1);
  });

  it('REQ-241, REQ-247: a full first page with more behind it reads 50+', async () => {
    const fifty = Array.from({ length: 50 }, (_, i) => approval(`apr_${String(i)}`));
    renderSignedIn({
      hash: '#/runs',
      routes: { [`GET ${PENDING}`]: () => json(200, page(fifty, 'cursor_2')) },
    });
    const link = await within(await mainNav()).findByRole('link', {
      name: 'Approvals, 50+ waiting',
    });
    expect(link.querySelector('[data-nav-count]')).toHaveTextContent('50+');
  });

  it('REQ-241, REQ-247: with nothing waiting the item has no count', async () => {
    const { calls } = renderSignedIn({ hash: '#/runs' });
    await waitFor(() => {
      expect(pendingReads(calls)).toHaveLength(1);
    });
    await screen.findByRole('heading', { level: 1, name: 'Runs' });
    const link = within(await mainNav()).getByRole('link', { name: 'Approvals' });
    expect(link.querySelector('[data-nav-count]')).toBeNull();
  });

  it('REQ-241, REQ-247: the overview and the inbox share the count’s read, so neither page asks twice', async () => {
    const routes = { [`GET ${PENDING}`]: () => json(200, page([approval('apr_1')])) };
    const overview = renderSignedIn({ hash: '#/', routes });
    await within(await mainNav()).findByRole('link', { name: 'Approvals, 1 waiting' });
    await screen.findByRole('heading', { level: 1, name: 'Overview' });
    expect(pendingReads(overview.calls)).toHaveLength(1);
    overview.unmount();
    const inbox = renderSignedIn({ hash: '#/approvals', routes });
    await within(await mainNav()).findByRole('link', { name: 'Approvals, 1 waiting' });
    await screen.findByRole('list', { name: /^Pending/ });
    expect(pendingReads(inbox.calls)).toHaveLength(1);
  });

  it('REQ-241, REQ-257: a token tab makes no approvals read for the nav', async () => {
    const { calls } = renderConsole({
      hash: '#/workflows',
      routes: { 'GET /workflows': () => json(200, []) },
    });
    await waitFor(() => {
      expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(['GET /workflows']);
    });
    expect(within(await mainNav()).getByRole('link', { name: 'Approvals' })).toBeInTheDocument();
  });

  it('REQ-241, REQ-247: a decision refreshes the count', async () => {
    const user = userEvent.setup();
    let pending = [approval('apr_1'), approval('apr_2')];
    renderSignedIn({
      hash: '#/approvals?approval=apr_1',
      routes: {
        [`GET ${PENDING}`]: () => json(200, page(pending)),
        'POST /approvals/apr_1/approve': () => {
          const row = pending[0];
          pending = pending.slice(1);
          return json(200, {
            ...row,
            status: 'approved',
            decided_by: 'usr_1',
            decided_at: '2026-11-30T12:00:00.000Z',
            run_status: 'waiting_approval',
          });
        },
        'GET /runs/run_apr_1?steps=summary': () => json(404, {}),
        'GET /runs/run_apr_2?steps=summary': () => json(404, {}),
      },
    });
    await within(await mainNav()).findByRole('link', { name: 'Approvals, 2 waiting' });
    const pane = await screen.findByRole('complementary', { name: 'Approval apr_1' });
    await user.click(within(pane).getByRole('button', { name: 'Approve' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Approve apr_1?' });
    await user.click(within(dialog).getByRole('button', { name: 'Approve' }));
    expect(
      await within(await mainNav()).findByRole('link', { name: 'Approvals, 1 waiting' }),
    ).toBeInTheDocument();
  });
});
