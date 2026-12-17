// @vitest-environment jsdom
import '../support/dom.js';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { RunWaterfall, stepLabel } from '../../src/components/run-waterfall.js';
import { toggleView } from '../../src/app/view.js';
import { axeViolations } from '../support/axe.js';
import { stepOf } from '../support/fixtures.js';

const T0 = '2026-12-12T10:00:00.000Z';
const at = (s: number): string => new Date(Date.parse(T0) + s * 1000).toISOString();

const steps = [
  stepOf({
    step_seq: 1,
    node_id: 'check_amount',
    type: 'condition',
    started_at: at(0),
    finished_at: at(1),
    duration_ms: 1000,
  }),
  stepOf({
    step_seq: 2,
    node_id: 'finance_gate',
    type: 'approval',
    status: 'waiting',
    started_at: at(1),
    finished_at: null,
    duration_ms: null,
  }),
];

function draw(): HTMLElement {
  render(
    <main>
      <RunWaterfall
        steps={steps}
        runStart={T0}
        runEnd={null}
        now={Date.parse(at(8))}
        selected={null}
        stepHref={(seq) => `#/runs/run_1?step=${String(seq)}`}
      />
    </main>,
  );
  return screen.getByRole('table', { name: 'Step timeline' });
}

describe('run timeline rows as in the app preview (D-3205)', () => {
  it('REQ-245: a row is step number, type tile and name, the bar, then the duration at the end', async () => {
    const table = draw();
    const head = within(table)
      .getAllByRole('columnheader')
      .map((h) => h.textContent);
    expect(head).toEqual(['Step', expect.stringContaining('Timeline'), 'Duration']);
    const row = within(table)
      .getByRole('rowheader', { name: /^Step ?1$/ })
      .closest('tr');
    if (row === null) throw new Error('no row for step 1');
    const cells = row.querySelectorAll('td');
    expect(cells[0]).toHaveTextContent(stepLabel('check_amount'));
    expect(stepLabel('check_amount')).toBe('Check amount');
    // The Developer view keeps the node id beside the name.
    expect(within(row).getByText('check_amount')).toHaveClass('font-mono');
    expect(cells[1]).toHaveClass('waterfall-track');
    expect(cells[1]).toHaveAttribute('aria-hidden', 'true');
    expect(cells[2]).toHaveClass('text-right', 'font-mono');
    expect(cells[2]).toHaveTextContent('1.0 s');
    // The status is in words beside the name, so the bar's colour never carries it alone.
    expect(cells[0]).toHaveTextContent(/succeeded/i);
    expect(await axeViolations(document.body)).toEqual([]);
  });

  it('REQ-245: a step waiting on a person has a hatched bar and its status in words', () => {
    const table = draw();
    const row = within(table)
      .getByRole('rowheader', { name: /^Step ?2$/ })
      .closest('tr');
    if (row === null) throw new Error('no row for step 2');
    const bar = row.querySelector('[data-waterfall-bar]');
    expect(bar).toHaveAttribute('fill', 'url(#waterfall-hatch-2)');
    expect(row.querySelector('pattern#waterfall-hatch-2')).not.toBeNull();
    const other = within(table)
      .getByRole('rowheader', { name: /^Step ?1$/ })
      .closest('tr');
    expect(other?.querySelector('[data-waterfall-bar]')).not.toHaveAttribute('fill');
    expect(within(row).getByText(/waiting/i)).toBeInTheDocument();
  });

  it('REQ-245: the open row is tinted and its number keeps contrast; attempt rows span the table', () => {
    const retried = stepOf({
      step_seq: 3,
      node_id: 'post_refund',
      type: 'http_request',
      started_at: at(2),
      finished_at: at(3),
      duration_ms: 1000,
      attempts: [
        { kind: 'http_call', status: 503, replayed: false },
        { kind: 'http_call', status: 200, replayed: false },
      ],
    });
    render(
      <main>
        <RunWaterfall
          steps={[...steps, retried]}
          runStart={T0}
          runEnd={null}
          now={Date.parse(at(8))}
          selected={1}
          stepHref={(seq) => `#/runs/run_1?step=${String(seq)}`}
        />
      </main>,
    );
    const table = screen.getByRole('table', { name: 'Step timeline' });
    const open = within(table).getByRole('rowheader', { name: /^Step ?1$/ });
    expect(open.closest('tr')).toHaveAttribute('aria-current', 'true');
    expect(open.closest('tr')).toHaveClass('bg-accent-subtle');
    expect(within(open).getByRole('link')).toHaveClass('text-fg-muted');
    const attempt = within(table).getByText(/^Attempt 1 of step 3:/);
    // One empty cell under the number, then the rest of the four columns.
    expect(attempt).toHaveAttribute('colspan', '3');
  });

  it('REQ-359: the Simple view shows the step name without the node id', () => {
    toggleView();
    try {
      const table = draw();
      const row = within(table)
        .getByRole('rowheader', { name: /^Step ?1$/ })
        .closest('tr');
      expect(row).toHaveTextContent('Check amount');
      expect(within(table).queryByText('check_amount')).not.toBeInTheDocument();
    } finally {
      toggleView();
    }
  });
});
