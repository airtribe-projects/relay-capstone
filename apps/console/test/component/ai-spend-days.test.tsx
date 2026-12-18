// @vitest-environment jsdom
import '../support/dom.js';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SpendDays, type MonthOutlook } from '../../src/routes/ai-spend-days.js';
import { Legend } from '../../src/routes/ai-usage-tiles.js';

const DAYS = [
  { day: '2026-12-01', cost_micros: '1000000' },
  { day: '2026-12-02', cost_micros: '2000000' },
];
const OUTLOOK: MonthOutlook = {
  monthEnd: '2026-12-31',
  projected: '40000000',
  low: '30000000',
  high: '50000000',
  budget: '60000000',
};

/** The wide chart (640 units) or the phone one (330), as SpendDays draws both. */
function chart(which: 'wide' | 'phone'): SVGSVGElement {
  const svgs = [...document.querySelectorAll<SVGSVGElement>('svg[data-spend-days]')];
  const svg = svgs.find((s) =>
    s.getAttribute('viewBox')?.startsWith(which === 'wide' ? '0 0 640' : '0 0 330'),
  );
  if (svg === undefined) throw new Error(`no ${which} chart`);
  return svg;
}

/** Every y in a path's M/L/V commands. */
function ys(d: string): number[] {
  const out: number[] = [];
  for (const m of d.matchAll(/([MLV])\s*(-?[\d.]+)(?:\s+(-?[\d.]+))?/g)) {
    out.push(Number(m[1] === 'V' ? m[2] : m[3]));
  }
  return out;
}

const textOf = (svg: SVGSVGElement, start: string): SVGTextElement => {
  const el = [...svg.querySelectorAll('text')].find((t) => t.textContent.startsWith(start));
  if (el === undefined) throw new Error(`no "${start}" label`);
  return el;
};

describe('REQ-418: the cumulative spend chart', () => {
  it('REQ-418: the line steps up by each day, so it adds the month up rather than plotting days', () => {
    render(<SpendDays days={DAYS} outlook={null} />);
    const svg = chart('wide');
    const line = svg.querySelector('path.stroke-accent:not([stroke-dasharray])');
    // $1 then $3 on a $0-$3 axis: the first day's riser stops a third of the way up, the second at the top.
    const steps = ys(line?.getAttribute('d') ?? '').slice(1);
    expect(steps).toEqual([163.3, 14]);
    const dot = svg.querySelector('circle');
    expect(Number(dot?.getAttribute('cy'))).toBe(14);
  });

  it('REQ-418: gridlines under a cent keep the digits that tell them apart', () => {
    render(<SpendDays days={[{ day: '2026-12-01', cost_micros: '100' }]} outlook={null} />);
    const labels = [...chart('wide').querySelectorAll('g > text')].map((t) => t.textContent);
    expect(labels).toEqual(['$0', '$0.00005', '$0.0001']);
  });

  it('REQ-418: a fractional budget is labelled in whole dollars, rounded to the nearest', () => {
    render(<SpendDays days={DAYS} outlook={{ ...OUTLOOK, budget: '20500000' }} />);
    expect(textOf(chart('wide'), 'budget').textContent).toBe('budget $21');
    expect(textOf(chart('phone'), 'budget').textContent).toBe('budget $21');
  });

  it('REQ-418: a forecast below the spend so far is clamped, so neither the line nor its range dips', () => {
    // $3 spent, but a stale forecast says $2 (range $1 to $2.50).
    const stale = {
      ...OUTLOOK,
      projected: '2000000',
      low: '1000000',
      high: '2500000',
      budget: null,
    };
    render(<SpendDays days={DAYS} outlook={stale} />);
    const svg = chart('wide');
    const dotY = Number(svg.querySelector('circle')?.getAttribute('cy'));
    const forecast = svg.querySelector('[data-forecast]');
    expect(forecast).not.toBeNull();
    const [band, dashed] = [...(forecast?.querySelectorAll('path') ?? [])];
    // Higher spend is a smaller y: no forecast point may sit below the dot.
    for (const y of [
      ...ys(band?.getAttribute('d') ?? ''),
      ...ys(dashed?.getAttribute('d') ?? ''),
    ]) {
      expect(y).toBeLessThanOrEqual(dotY + 0.05);
    }
    expect(textOf(svg, '~$').textContent).toBe('~$3');
  });

  it('REQ-418: the dashed forecast ends inside its range', () => {
    render(
      <SpendDays days={DAYS} outlook={{ ...OUTLOOK, projected: '60000000', high: '50000000' }} />,
    );
    const forecast = chart('wide').querySelector('[data-forecast]');
    const [band, dashed] = [...(forecast?.querySelectorAll('path') ?? [])];
    const [, high, low] = ys(band?.getAttribute('d') ?? '');
    const end = ys(dashed?.getAttribute('d') ?? '').at(-1) ?? NaN;
    expect(end).toBeGreaterThanOrEqual(high ?? NaN);
    expect(end).toBeLessThanOrEqual(low ?? NaN);
  });

  it('REQ-418: a six-figure budget label fits the wide chart instead of running off its edge', () => {
    render(<SpendDays days={DAYS} outlook={{ ...OUTLOOK, budget: '250000000000' }} />);
    const svg = chart('wide');
    for (const label of [textOf(svg, 'budget'), textOf(svg, '~$')]) {
      // Labels are 11 px mono, about 6.6 units a character.
      const right = Number(label.getAttribute('x')) + label.textContent.length * 6.6;
      expect(right).toBeLessThanOrEqual(640);
    }
    expect(textOf(svg, 'budget').textContent).toBe('budget $250,000');
  });

  it('REQ-418: on a phone the budget label sits above its rule, at the left', () => {
    render(<SpendDays days={DAYS} outlook={OUTLOOK} />);
    const svg = chart('phone');
    const rule = svg.querySelector('[data-budget] line');
    const label = textOf(svg, 'budget');
    expect(Number(label.getAttribute('y'))).toBeLessThan(Number(rule?.getAttribute('y1')));
    expect(Number(label.getAttribute('x'))).toBeLessThan(330 / 2);
  });
});

describe("REQ-418: the chart's key", () => {
  const key = (props: Parameters<typeof Legend>[0]): string => {
    const { container, unmount } = render(<Legend {...props} />);
    const text = container.textContent;
    unmount();
    return text;
  };

  it('REQ-418: the key names only what is drawn: no budget, no projection, no range', () => {
    expect(key({ actual: true, forecast: true, range: true, budget: true })).toBe(
      'ActualForecastForecast rangeBudget',
    );
    expect(key({ actual: true, forecast: true, range: true, budget: false })).toBe(
      'ActualForecastForecast range',
    );
    expect(key({ actual: true, forecast: false, range: false, budget: true })).toBe('ActualBudget');
    // A projection with no low and high draws a dashed line but no band.
    expect(key({ actual: true, forecast: true, range: false, budget: false })).toBe(
      'ActualForecast',
    );
  });

  it('REQ-418: an empty chart has no Actual key', () => {
    expect(key({ actual: false, forecast: false, range: false, budget: false })).toBe('');
    render(<SpendDays days={[]} outlook={OUTLOOK} />);
    expect(screen.queryByText(/so far/)).toBeNull();
  });
});
