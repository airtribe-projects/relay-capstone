// @vitest-environment jsdom
import '../support/dom.js';
import { act, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunWaterfall, WINDOW_FROM } from '../../src/components/run-waterfall.js';
import { stepOf } from '../support/fixtures.js';

const ROW = 40;
const T0 = Date.parse('2026-12-12T10:00:00.000Z');

const steps = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    stepOf({
      step_seq: i + 1,
      node_id: `s${String(i + 1)}`,
      type: 'delay',
      started_at: new Date(T0 + i * 100).toISOString(),
      finished_at: new Date(T0 + i * 100 + 50).toISOString(),
      duration_ms: 50,
    }),
  );

// jsdom has no layout: every row is ROW px tall, and the table body starts `top` px from the
// top of the 800 px screen.
let top = 0;
function layout(): void {
  vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const height = this.tagName === 'TR' ? ROW : 0;
    const y = this.tagName === 'TBODY' ? top : 0;
    return new DOMRect(0, y, 100, height);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  top = 0;
});

function waterfall(n: number) {
  return render(
    <RunWaterfall
      steps={steps(n)}
      runStart={new Date(T0).toISOString()}
      runEnd={new Date(T0 + n * 100).toISOString()}
      now={T0 + n * 100}
      selected={null}
      stepHref={(seq) => `#/runs/run_1?step=${String(seq)}`}
    />,
  );
}

const table = () => screen.getByRole('table', { name: 'Step timeline' });
const drawnRows = () =>
  within(table())
    .getAllByRole('row')
    .filter((r) => r.closest('tbody') !== null);

describe('the step timeline window (REQ-245, D-3027)', () => {
  it('REQ-245: up to the threshold every row is drawn and no spacer stands in', () => {
    layout();
    waterfall(WINDOW_FROM);
    expect(drawnRows()).toHaveLength(WINDOW_FROM);
    expect(document.querySelector('[data-spacer]')).toBeNull();
  });

  it('REQ-245: past it, the rows on screen and 15 beyond are drawn, a spacer holds the rest, and every row keeps its index', () => {
    layout();
    waterfall(150);
    expect(table()).toHaveAttribute('aria-rowcount', '151');
    // 800 px of 40 px rows is 20, plus 15 below the screen.
    expect(drawnRows()).toHaveLength(35);
    expect(drawnRows()[0]).toHaveAttribute('aria-rowindex', '2');
    const spacer = document.querySelector<HTMLElement>('[data-spacer] td');
    expect(spacer?.style.height).toBe(`${String((150 - 35) * ROW)}px`);
    expect(spacer?.closest('tr')).toHaveAttribute('aria-hidden', 'true');
  });

  it('REQ-245: scrolling moves the window, and the rows above give way to a spacer', async () => {
    layout();
    waterfall(150);
    top = -2_000;
    await act(async () => {
      document.dispatchEvent(new Event('scroll'));
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    // 2,000 px down is row 50; 15 above it are kept.
    expect(drawnRows()[0]).toHaveAttribute('aria-rowindex', String(35 + 2));
    expect(within(table()).getByRole('link', { name: /^Step ?60$/ })).toBeInTheDocument();
    expect(within(table()).queryByRole('link', { name: /^Step ?1$/ })).toBeNull();
  });

  it('REQ-245: without layout (no row height) every row is drawn', () => {
    waterfall(150);
    expect(drawnRows()).toHaveLength(150);
  });
});
