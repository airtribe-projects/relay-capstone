// @vitest-environment jsdom
import '../support/dom.js';
import { screen, waitFor, within } from '@testing-library/react';
import type { Approval } from '@relay/contract';
import { describe, expect, it } from 'vitest';
import { BUTTON_VARIANTS, DANGER_OUTLINE } from '../../src/components/button.js';
import { toggleView } from '../../src/app/view.js';
import { axeViolations } from '../support/axe.js';
import { json } from '../support/fake-api.js';
import { runOf, stepOf } from '../support/fixtures.js';
import { renderSignedIn } from '../support/render.js';

const ID = 'run_b73e0c21-5f1a-4c3e-9d2b-7a8e4454b9d0';
const T0 = '2026-12-10T08:00:00.000Z';

const waiting = runOf('wf_expense_approval', {
  run_id: ID,
  status: 'waiting_approval',
  started_at: T0,
  finished_at: null,
  duration_ms: null,
  steps_executed: 2,
  steps: [
    stepOf({ step_seq: 1, node_id: 'is_large', type: 'condition', output: { result: true } }),
    stepOf({
      step_seq: 2,
      node_id: 'finance_gate',
      type: 'approval',
      status: 'waiting',
      approval_id: 'apr_9',
      output: null,
      finished_at: null,
      duration_ms: null,
    }),
  ],
});

const approval: Approval = {
  id: 'apr_9',
  run_id: ID,
  workflow_id: 'wf_expense_approval',
  node_id: 'finance_gate',
  step_seq: 2,
  message: 'Expense of $250 needs approval',
  status: 'pending',
  decided_by: null,
  decided_at: null,
  created_at: T0,
};

const routes = {
  [`GET /runs/${ID}`]: () => json(200, waiting),
  'GET /approvals/apr_9': () => json(200, approval),
};

describe('run page head as in the app preview (D-3203, D-3204)', () => {
  it('REQ-245, REQ-241: the title is "run" and the short id in mono, the top bar shows the crumb, and the whole id copies', async () => {
    renderSignedIn({ hash: `#/runs/${ID}`, routes });
    const heading = await screen.findByRole('heading', { level: 1, name: `Run ${ID}` });
    expect(heading).toHaveTextContent(/^run b73e0c21/);
    expect(within(heading).getByTitle(ID)).toHaveClass('font-mono');
    expect(document.querySelector('[data-page-title]')).toHaveTextContent('Runs / b73e0c21');
    const header = heading.closest<HTMLElement>('[data-page-header]');
    if (header === null) throw new Error('no page header');
    expect(await within(header).findByRole('button', { name: 'Copy run id' })).toBeInTheDocument();
  });

  it('REQ-359: the Simple view titles the page "Run" and the top bar names only the section', async () => {
    toggleView();
    try {
      renderSignedIn({ hash: `#/runs/${ID}`, routes });
      const heading = await screen.findByRole('heading', { level: 1, name: 'Run' });
      expect(heading).not.toHaveTextContent('b73e0c21');
      expect(document.querySelector('[data-page-title]')).toHaveTextContent(/^Runs$/);
      await screen.findByRole('button', { name: 'Cancel run' });
      expect(screen.queryByRole('button', { name: 'Copy run id' })).not.toBeInTheDocument();
    } finally {
      toggleView();
    }
  });

  it('REQ-245, REQ-035: a waiting run says how long it has run so far, and Cancel run is the danger outline', async () => {
    renderSignedIn({ hash: `#/runs/${ID}`, routes });
    const cancel = await screen.findByRole('button', { name: 'Cancel run' });
    for (const c of DANGER_OUTLINE.split(' ')) expect(cancel).toHaveClass(c);
    const duration = screen.getByText('Duration', { selector: 'dt' }).nextElementSibling;
    expect(duration).toHaveTextContent(/ so far$/);
  });

  it('REQ-245: a queued run says when it was asked for, and a finished one gives its duration without "so far" (D-3204)', async () => {
    const fact = (term: string) => screen.getByText(term, { selector: 'dt' }).nextElementSibling;
    const queued = { ...waiting, status: 'queued' as const, started_at: null, steps: [] };
    const { unmount } = renderSignedIn({
      hash: `#/runs/${ID}`,
      routes: { [`GET /runs/${ID}`]: () => json(200, queued) },
    });
    await screen.findByText('Started', { selector: 'dt' });
    expect(fact('Started')).toHaveTextContent(/^queued /);
    expect(fact('Duration')).toHaveTextContent('not finished');
    unmount();
    const done = {
      ...waiting,
      status: 'succeeded' as const,
      finished_at: '2026-12-10T08:00:04.000Z',
      duration_ms: 4000,
      steps: [],
    };
    renderSignedIn({
      hash: `#/runs/${ID}`,
      routes: { [`GET /runs/${ID}`]: () => json(200, done) },
    });
    await screen.findByText('Started', { selector: 'dt' });
    expect(fact('Duration')).toHaveTextContent(/^4\.0 s$/);
    expect(fact('Started')?.querySelector('time')).toHaveAttribute('datetime', T0);
  });

  it('REQ-245, REQ-247: the approval callout decides with the inbox pair: success Approve, danger outline Reject', async () => {
    renderSignedIn({ hash: `#/runs/${ID}`, routes });
    const callout = await screen.findByRole('note', { name: 'Waiting for approval' });
    const approve = await within(callout).findByRole('button', { name: 'Approve' });
    for (const c of BUTTON_VARIANTS.success.split(' ')) expect(approve).toHaveClass(c);
    const reject = within(callout).getByRole('button', { name: 'Reject' });
    for (const c of DANGER_OUTLINE.split(' ')) expect(reject).toHaveClass(c);
    expect(reject).not.toHaveClass('bg-danger-solid');
    // Each decision carries its icon, as the inbox's buttons do.
    expect(approve.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(reject.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    await waitFor(async () => {
      expect(await axeViolations(document.body)).toEqual([]);
    });
  });
});
