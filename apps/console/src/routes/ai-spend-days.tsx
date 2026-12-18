import type { JSX } from 'react';
import { formatMicros } from '../app/ai-request-filter.js';

interface Day {
  readonly day: string;
  readonly cost_micros: string;
}

/** Where the month is heading, drawn past the last day when the window is the month (D-3214). */
export interface MonthOutlook {
  /** The month's last UTC day, `YYYY-MM-DD`. */
  readonly monthEnd: string;
  readonly projected: string | null;
  readonly low: string | null;
  readonly high: string | null;
  /** The workspace budget, or null without one. */
  readonly budget: string | null;
}

const DAY_MS = 86_400_000;
const LABEL = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const dayLabel = (day: string): string => LABEL.format(Date.parse(`${day}T00:00:00Z`));
const pt = (px: number, py: number): string => `${px.toFixed(1)} ${py.toFixed(1)}`;
const dollars = (micros: string | null): number | null =>
  micros === null ? null : Number(BigInt(micros)) / 1e6;

/** A round step for three or four gridlines up to `max` dollars: 1, 2 or 5 times a power of ten. */
export function niceStep(max: number): number {
  if (max <= 0) return 1;
  const rough = max / 3;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map((m) => m * power).find((s) => s >= rough);
  return step ?? 10 * power;
}

/** Whether the chart draws a forecast: a projection, and month-end days still to come. */
export function drawsForecast(days: readonly Day[], outlook: MonthOutlook | null): boolean {
  const last = days[days.length - 1];
  return (
    outlook !== null &&
    outlook.projected !== null &&
    last !== undefined &&
    outlook.monthEnd > last.day
  );
}

/** Whether the forecast has a range to shade: a forecast with both its low and its high. */
export function drawsRange(days: readonly Day[], outlook: MonthOutlook | null): boolean {
  return drawsForecast(days, outlook) && outlook?.low != null && outlook.high != null;
}

/** Cumulative spend against the budget, as the preview draws it (D-3214); the day table speaks it. */
export function SpendDays(props: {
  days: readonly Day[];
  outlook: MonthOutlook | null;
}): JSX.Element | null {
  return (
    <>
      {/* Drawn twice, so labels keep their size: a viewBox scales its text with it. */}
      <Cumulative {...props} width={640} className="hidden h-72 sm:block" />
      <Cumulative {...props} width={330} className="h-52 sm:hidden" />
    </>
  );
}

const H = 260;
const LEFT = 44;
const TOP = 14;
const BOTTOM = 22;

function Cumulative(props: {
  days: readonly Day[];
  outlook: MonthOutlook | null;
  width: number;
  className: string;
}): JSX.Element | null {
  const { days, outlook } = props;
  const first = days[0];
  if (first === undefined) return null;
  const W = props.width;
  const wide = W >= 520;
  let sum = 0;
  const totals = days.map((d) => (sum += Number(BigInt(d.cost_micros)) / 1e6));
  const start = Date.parse(`${first.day}T00:00:00Z`);
  const lastDay = days[days.length - 1]?.day ?? first.day;
  const end = Date.parse(`${outlook?.monthEnd ?? lastDay}T00:00:00Z`);
  const slots = Math.max(1, Math.round((end - start) / DAY_MS) + 1);
  // The month can't end below what is already spent, nor the projection outside its range: a
  // forecast cached before the latest spend would otherwise draw the line running downhill.
  const rawProjected = dollars(outlook?.projected ?? null);
  const projected = rawProjected === null ? null : Math.max(rawProjected, sum);
  const rawLow = dollars(outlook?.low ?? null);
  const rawHigh = dollars(outlook?.high ?? null);
  const low = rawLow === null ? null : Math.max(Math.min(rawLow, projected ?? rawLow), sum);
  const high = rawHigh === null ? null : Math.max(rawHigh, projected ?? sum, sum);
  const budget = dollars(outlook?.budget ?? null);
  const budgetLabel =
    budget === null ? '' : `budget $${Math.round(budget).toLocaleString('en-US')}`;
  const forecastLabel =
    projected === null ? '' : `~$${Math.round(projected).toLocaleString('en-US')}`;
  // Labels are 11 px mono, about 6.6 units a character; the wide chart's right column fits the
  // longer of its two labels, so a six-figure budget isn't cut off at the edge.
  const right = wide
    ? Math.max(96, 10 + Math.max(budgetLabel.length, forecastLabel.length) * 6.6)
    : 12;
  const peak = Math.max(sum, projected ?? 0, high ?? 0, budget ?? 0);
  const step = niceStep(peak);
  const top = Math.max(step, Math.ceil(peak / step) * step);
  const plotW = W - LEFT - right;
  const plotH = H - TOP - BOTTOM;
  const x = (slot: number): number => LEFT + (slot / slots) * plotW;
  const y = (v: number): number => TOP + plotH - (v / top) * plotH;
  const ticks: number[] = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticks.push(v);
  // The default three decimals print every gridline of a sub-cent month as $0; micros cap it at six.
  const tickDigits = Math.min(6, Math.max(0, -Math.floor(Math.log10(step))));
  let line = `M${x(0).toFixed(1)} ${y(0).toFixed(1)}`;
  totals.forEach((v, i) => {
    line += `V${y(v).toFixed(1)}H${x(i + 1).toFixed(1)}`;
  });
  const lastX = x(days.length);
  const lastY = y(sum);
  const endX = x(slots);
  const spent = days.reduce((t, d) => t + BigInt(d.cost_micros), 0n);
  // Flip or nudge the labels to stay readable.
  const soFar = `${formatMicros(spent.toString())} so far`;
  const soFarEnd = lastX + 8 + soFar.length * 6.6 > W - right;
  const near = projected !== null && budget !== null && Math.abs(y(projected) - y(budget)) < 12;
  const forecastLabelY =
    projected === null ? 0 : y(projected) + (near ? (y(projected) >= y(budget) ? 16 : -8) : 4);
  const labelled = [...new Set([0, Math.floor((slots - 1) / 2), slots - 1])];
  return (
    <svg
      aria-hidden="true"
      data-spend-days=""
      viewBox={`0 0 ${String(W)} ${String(H)}`}
      className={`w-full overflow-visible font-mono text-2xs ${props.className}`}
    >
      {ticks.map((v) => (
        <g key={v}>
          <line x1={LEFT} x2={W - right} y1={y(v)} y2={y(v)} className="stroke-border" />
          <text x={LEFT - 6} y={y(v) + 3} textAnchor="end" className="fill-fg-muted">
            ${v.toLocaleString('en-US', { maximumFractionDigits: tickDigits })}
          </text>
        </g>
      ))}
      {labelled.map((slot) => (
        <text
          key={slot}
          x={slot === 0 ? x(0) : slot === slots - 1 ? x(slots) : x(slot + 0.5)}
          y={H - 6}
          textAnchor={slot === 0 ? 'start' : slot === slots - 1 ? 'end' : 'middle'}
          className="fill-fg-muted"
        >
          {dayLabel(new Date(start + slot * DAY_MS).toISOString().slice(0, 10))}
        </text>
      ))}
      <path d={`${line}V${y(0).toFixed(1)}Z`} className="fill-accent/15" />
      <path d={line} fill="none" strokeWidth="2" className="stroke-accent" />
      {projected !== null && drawsForecast(days, outlook) && (
        <g data-forecast="">
          {low !== null && high !== null && (
            <path
              d={`M${pt(lastX, lastY)}L${pt(endX, y(high))}L${pt(endX, y(low))}Z`}
              className="fill-accent/15"
            />
          )}
          <path
            d={`M${pt(lastX, lastY)}L${pt(endX, y(projected))}`}
            strokeWidth="1.5"
            strokeDasharray="5 4"
            className="stroke-accent"
          />
          {wide && (
            <text x={endX + 6} y={forecastLabelY} className="fill-accent">
              {forecastLabel}
            </text>
          )}
        </g>
      )}
      {budget !== null && (
        <g data-budget="">
          <line
            x1={LEFT}
            x2={W - right}
            y1={y(budget)}
            y2={y(budget)}
            strokeWidth="1.5"
            className="stroke-fg"
          />
          {/* Narrow, the label sits above the rule at the left: there is no right column. */}
          <text
            x={wide ? W - right + 6 : LEFT + 4}
            y={wide ? y(budget) + 4 : y(budget) - 5}
            className="fill-fg font-medium"
          >
            {budgetLabel}
          </text>
        </g>
      )}
      <circle cx={lastX} cy={lastY} r="3.5" className="fill-accent" />
      <text
        x={soFarEnd ? lastX - 8 : lastX + 8}
        y={Math.min(lastY + 16, TOP + plotH - 4)}
        textAnchor={soFarEnd ? 'end' : 'start'}
        className="fill-fg font-medium"
      >
        {soFar}
      </text>
    </svg>
  );
}
