import type { JSX } from 'react';
import type { AiSpend, AiSpendBreakdown, AiSpendForecast } from '@relay/contract';
import { bandText, formatDay, projectedTotal } from '../app/ai-forecast.js';
import { formatMicros } from '../app/ai-request-filter.js';
import {
  barPercent,
  hitRate,
  USAGE_RANGES,
  type ReadableRange,
  type UsageRange,
} from '../app/ai-usage.js';
import { KpiStrip, Kpi } from '../components/kpi-strip.js';
import { Spark } from '../components/spark.js';

type DaySpendRow = AiSpendBreakdown['days'][number];

const count = (n: number): string => n.toLocaleString('en-US');
const WINDOWS: readonly UsageRange[] = ['7d', 'mtd', '90d'];
const toDollars = (micros: string): number => Number(BigInt(micros)) / 1e6;

/** Tokens as the preview writes them: 31.0M, 48.2K, or the count under a thousand. */
const tokens = (n: number): string =>
  n < 1000 ? count(n) : n < 999_950 ? `${(n / 1e3).toFixed(1)}K` : `${(n / 1e6).toFixed(1)}M`;
// With thousands separators, which format.ts's plural leaves out.
const callCount = (n: number): string => `${count(n)} ${n === 1 ? 'call' : 'calls'}`;

/** No source for the number yet: a dash read as "unknown", with the reason under it. */
const NONE = (
  <>
    <span aria-hidden="true">—</span>
    <span className="visually-hidden">unknown</span>
  </>
);

/** The preview's six tiles (D-3214); the ledger records no fallback or repair, so those say why. */
export function Tiles(props: {
  spend: AiSpend;
  days: readonly DaySpendRow[] | null;
  range: ReadableRange;
  forecast: AiSpendForecast | undefined;
  /** The forecast read failed; the panel below has its retry. */
  forecastFailed: boolean;
  gateway: boolean;
}): JSX.Element {
  const { total } = props.spend;
  const days = props.days ?? [];
  const spark = (
    values: number[],
    tone: 'ink' | 'success' | 'accent' = 'ink',
  ): JSX.Element | undefined =>
    days.length < 2 ? undefined : <Spark values={values} tone={tone} />;
  const f = props.forecast;
  const budget = f?.budgets.find((b) => b.scope === 'workspace');
  const projected = f === undefined ? null : projectedTotal(f.total);
  const band = f === undefined ? null : bandText(f.total);
  const pct = (part: string | null): string =>
    budget === undefined || part === null
      ? '0%'
      : `${String(barPercent(part, budget.limit_micros))}%`;
  const cached = total.cache_hits > 0 || props.gateway;
  return (
    <KpiStrip label="Key numbers">
      <Kpi
        label={props.range === 'mtd' ? 'Spend, month to date' : 'Spend, last 7 days'}
        detail={
          total.unpriced_calls > 0 ? `${count(total.unpriced_calls)} unpriced` : 'all calls priced'
        }
        spark={spark(
          days.map((d) => toDollars(d.cost_micros)),
          'accent',
        )}
      >
        {formatMicros(total.cost_micros)}
      </Kpi>
      <Kpi
        label={f === undefined ? 'Forecast, month end' : `Forecast, ${formatDay(f.month_end)}`}
        detail={
          f === undefined
            ? props.forecastFailed
              ? "couldn't load"
              : 'loading'
            : band === null
              ? 'needs 7 days of history'
              : `range ${band}`
        }
        spark={
          budget === undefined || f === undefined ? undefined : (
            // The month so far, then the rest of the forecast, against the budget.
            <svg
              aria-hidden="true"
              viewBox="0 0 100 4"
              preserveAspectRatio="none"
              className="mt-2 h-1.5 w-full"
            >
              <rect width="100" height="4" className="fill-subtle" />
              <rect width={pct(projected)} height="4" className="fill-accent/35" />
              <rect width={pct(f.total.month_to_date_micros)} height="4" className="fill-accent" />
            </svg>
          )
        }
      >
        {projected === null ? NONE : formatMicros(projected)}
      </Kpi>
      <Kpi
        label="Tokens"
        detail={`${callCount(total.calls)} · ${count(total.prompt_tokens)} in / ${count(total.completion_tokens)} out`}
        spark={spark(days.map((d) => d.prompt_tokens + d.completion_tokens))}
      >
        {tokens(total.prompt_tokens + total.completion_tokens)}
      </Kpi>
      <Kpi
        label="Cache hit rate"
        detail={cached ? `${callCount(total.cache_hits)} from the cache` : 'needs the AI gateway'}
        spark={
          cached
            ? spark(
                days.map((d) => d.cache_hits),
                'success',
              )
            : undefined
        }
      >
        {cached ? hitRate(total.cache_hits, total.calls) : NONE}
      </Kpi>
      <Kpi label="Fallbacks" detail="not in the cost ledger yet">
        {NONE}
      </Kpi>
      <Kpi label="Schema repairs" detail="per workflow, in AI step health">
        {NONE}
      </Kpi>
    </KpiStrip>
  );
}

/**
 * The window as one segmented control, the preview's 7d / MTD / 90d switch (D-3214). 90d stays
 * in the row but can't be pressed: the api reads at most 31 days.
 */
export function WindowPicker(props: {
  range: ReadableRange;
  onRange: (range: ReadableRange) => void;
}): JSX.Element {
  return (
    <div
      role="group"
      aria-label="Window"
      className="inline-flex flex-wrap gap-0.5 rounded-control border border-border-strong bg-surface p-0.5"
    >
      {WINDOWS.map((key) => {
        const current = key === props.range;
        const can = key !== '90d';
        return (
          <button
            key={key}
            type="button"
            aria-pressed={current}
            aria-disabled={can ? undefined : true}
            aria-describedby={can ? undefined : 'ai-usage-90d'}
            title={USAGE_RANGES[key].label}
            className={`rounded-control border-0 px-2 py-0.5 font-mono text-sm ${
              current
                ? 'bg-primary text-on-primary'
                : can
                  ? 'bg-transparent text-fg hover:bg-hover'
                  : 'cursor-not-allowed bg-transparent text-fg-subtle'
            }`}
            onClick={() => {
              if (key !== '90d' && !current) props.onRange(key);
            }}
          >
            {USAGE_RANGES[key].button}
          </button>
        );
      })}
      <span id="ai-usage-90d" className="visually-hidden">
        Usage reads at most 31 days at a time.
      </span>
    </div>
  );
}

/** A cost's share of the dearest row as a bar beside the figure, as in the preview's tables. */
export function CostBar(props: { part: string; max: string }): JSX.Element {
  return (
    // The cost cell says it in words; the bar is for the eye.
    <svg
      aria-hidden="true"
      className="mr-2 inline-block h-1.5 w-24 align-middle text-accent max-md:hidden"
      viewBox="0 0 100 2"
      preserveAspectRatio="none"
    >
      <rect width="100" height="2" className="fill-subtle" />
      <rect width={barPercent(props.part, props.max)} height="2" fill="currentColor" />
    </svg>
  );
}

/** The chart's key, naming only what the chart draws. */
export function Legend(props: {
  actual: boolean;
  forecast: boolean;
  range: boolean;
  budget: boolean;
}): JSX.Element {
  const key = (swatch: string, text: string): JSX.Element => (
    <span className="inline-flex items-center gap-1.5">
      <i aria-hidden="true" className={`inline-block h-2 w-2.5 ${swatch}`} />
      {text}
    </span>
  );
  return (
    <span className="flex flex-wrap gap-3 text-xs text-fg-muted">
      {props.actual && key('bg-accent', 'Actual')}
      {props.forecast && key('border-t-2 border-dashed border-accent', 'Forecast')}
      {props.range && key('bg-accent/15', 'Forecast range')}
      {props.budget && key('bg-fg', 'Budget')}
    </span>
  );
}
