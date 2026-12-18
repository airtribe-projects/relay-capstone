// @vitest-environment jsdom
import '../support/dom.js';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Column } from '../../src/app/overview-range.js';
import { RunsChart } from '../../src/charts/runs-chart.js';

const LABEL = 'Runs created in the last 24 hours, per hour';
const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 11, 1, 10);
const zero = {
  queued: 0,
  running: 0,
  waiting_approval: 0,
  succeeded: 0,
  failed: 0,
  cancelled: 0,
};
const column = (start: number, over: Partial<typeof zero>): Column => {
  const by_status = { ...zero, ...over };
  return { start, by_status, total: Object.values(by_status).reduce((a, b) => a + b, 0) };
};

/** The highest point a column's bars reach, in plot units from the top. */
function top(svg: SVGElement, start: number, columns: readonly Column[]): number {
  const at = columns.findIndex((c) => c.start === start);
  const rects = [...svg.querySelectorAll('rect[data-series]')].filter(
    (r) => Number(r.getAttribute('x')) === at * 10 + 2,
  );
  return Math.min(...rects.map((r) => Number(r.getAttribute('y'))));
}

describe('RunsChart', () => {
  it('REQ-248: a bucket split over four series never draws taller than a bigger one-series bucket', () => {
    const columns = [
      column(T0, { succeeded: 100 }),
      column(T0 + HOUR, { succeeded: 1, running: 1, waiting_approval: 1, failed: 1 }),
      column(T0 + 2 * HOUR, { succeeded: 5 }),
    ];
    const { container } = render(<RunsChart columns={columns} bucket="hour" label={LABEL} />);
    const svg = container.querySelector('figure svg');
    if (!(svg instanceof SVGElement)) throw new Error('no bars');
    // The axis tops out at 100, so four runs stand 4 units tall and five runs 5, gaps included.
    expect(top(svg, T0 + HOUR, columns)).toBeCloseTo(96);
    expect(top(svg, T0 + 2 * HOUR, columns)).toBeCloseTo(95);
    const four = [...svg.querySelectorAll('rect[data-series]')].filter(
      (r) => Number(r.getAttribute('x')) === 12,
    );
    expect(four.map((r) => r.getAttribute('data-series'))).toEqual([
      'succeeded',
      'other',
      'waiting',
      'failed',
    ]);
  });

  it('REQ-248: a refresh that drops the oldest hour keeps the numbers and tab stop on the same hour', () => {
    const at = (n: number) => T0 + n * HOUR;
    const first = [0, 1, 2, 3].map((n) => column(at(n), { succeeded: n + 1 }));
    const view = render(<RunsChart columns={first} bucket="hour" label={LABEL} />);
    const items = () => within(screen.getByRole('list', { name: LABEL })).getAllByRole('listitem');
    const readout = () => document.querySelector('figure [data-tooltip]')?.textContent;
    fireEvent.focus(items()[1] ?? document.body);
    expect(readout()).toMatch(/11:00 UTC: 2 runs/);

    const next = [1, 2, 3, 4].map((n) => column(at(n), { succeeded: n + 1 }));
    view.rerender(<RunsChart columns={next} bucket="hour" label={LABEL} />);
    expect(readout()).toMatch(/11:00 UTC: 2 runs/);
    expect(items().map((li) => li.tabIndex)).toEqual([0, -1, -1, -1]);

    // The hour shown leaves the range: its numbers go, and the tab stop moves to the next hour in it.
    const later = [2, 3, 4, 5].map((n) => column(at(n), { succeeded: n + 1 }));
    view.rerender(<RunsChart columns={later} bucket="hour" label={LABEL} />);
    expect(readout()).toBe('Point at or focus a column for its numbers.');
    expect(items().map((li) => li.tabIndex)).toEqual([0, -1, -1, -1]);
  });
});
