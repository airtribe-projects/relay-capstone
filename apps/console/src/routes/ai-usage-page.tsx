import { FeatureOff } from '../components/feature-off.js';
import { useState, type JSX, type ReactNode } from 'react';
import { leadText, projectedTotal } from '../app/ai-forecast.js';
import { Panel, PANEL_PAD } from '../components/panel.js';
import { drawsForecast, drawsRange, SpendDays, type MonthOutlook } from './ai-spend-days.js';
import { CostBar, Legend, Tiles, WindowPicker } from './ai-usage-tiles.js';
import type { AiSpend, AiSpendBreakdown, AiSpendForecast } from '@relay/contract';
import { ApiError } from '../api/api-fetch.js';
import { formatMicros } from '../app/ai-request-filter.js';
import {
  cutLists,
  fillDays,
  parseUsageRange,
  shareOf,
  SPEND_LIST_MAX,
  USAGE_RANGES,
  usageCsv,
  usageParams,
  type ReadableRange,
} from '../app/ai-usage.js';
import { hrefFor } from '../app/router.js';
import { Button, buttonClass } from '../components/button.js';
import { EmptyState } from '../components/empty-state.js';
import { ErrorBanner } from '../components/error-banner.js';
import { Loading } from '../components/loading.js';
import { Time } from '../components/time.js';
import { useAiSpend, useAiSpendBreakdown, useAiSpendForecast } from '../hooks/use-ai-spend.js';
import { SpendForecast } from './ai-forecast-panel.js';
import { SpendAnomalies } from './spend-anomaly-panel.js';
import { PastWeeks, SpendInsights } from './ai-insights-panel.js';
import {
  aiGatewayEnabled,
  aiInsightsEnabled,
  costLedgerEnabled,
  spendAnomaliesEnabled,
  useBootFlagsQuery,
} from '../hooks/use-profile.js';

/** `#/ai/usage?range=`: the window, kept as text so an unknown value falls back, not 404s. */
export interface AiUsageSearch {
  range?: string | undefined;
}

const CELL =
  'max-md:flex max-md:gap-2 max-md:border-0 max-md:py-0.5 max-md:before:w-24 ' +
  'max-md:before:shrink-0 max-md:before:text-fg-muted max-md:before:content-[attr(data-label)]';
const NUM = `${CELL} tabular-nums`;

const count = (n: number): string => n.toLocaleString('en-US');

function SpendTable(props: {
  caption: string;
  headers: readonly string[];
  children: ReactNode;
  /** False for a table only assistive tech reads: a hidden scroller would be an unreachable focus stop. */
  scroll?: boolean;
}): JSX.Element {
  const table = (
    <table role="table" className="w-full max-md:block">
      {/* The panel's title says it on screen; the caption names the table for assistive tech. */}
      <caption className="visually-hidden">{props.caption}</caption>
      <thead role="rowgroup" className="max-md:sr-only">
        <tr role="row">
          {props.headers.map((h) => (
            <th key={h} role="columnheader" scope="col">
              {h}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup" className="max-md:grid max-md:gap-2 max-md:p-3">
        {props.children}
      </tbody>
    </table>
  );
  return props.scroll === false ? table : <div className="overflow-x-auto">{table}</div>;
}

const dearestOf = (rows: readonly { cost_micros: string }[]): string =>
  rows.reduce((max, r) => (BigInt(r.cost_micros) > BigInt(max) ? r.cost_micros : max), '0');

const ROW = 'max-md:block max-md:rounded-control max-md:border max-md:border-border max-md:p-2';

function download(spend: AiSpend, range: ReadableRange): void {
  const url = URL.createObjectURL(new Blob([usageCsv(spend)], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = `ai-usage-${range}-${spend.to.slice(0, 10)}.csv`;
  link.click();
  // After the click's task, so the browser has started the download before the URL goes.
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}

type DaySpendRow = ReturnType<typeof fillDays>[number];

function WorkflowTable(props: { spend: AiSpend }): JSX.Element {
  const { spend } = props;
  const { total } = spend;
  const dearest = dearestOf(spend.workflows);
  return (
    <SpendTable
      caption="Spend by workflow, dearest first"
      headers={['Workflow', 'Calls', 'Tokens in', 'Tokens out', 'Unpriced', 'Cost', 'Share']}
    >
      {spend.workflows.map((w) => (
        <tr role="row" key={w.workflow_id} className={ROW}>
          <td role="cell" data-label="Workflow" className={`${CELL} font-mono text-xs`}>
            <a href={hrefFor({ name: 'workflow', workflowId: w.workflow_id })}>{w.workflow_id}</a>
          </td>
          <td role="cell" data-label="Calls" className={NUM}>
            {count(w.calls)}
          </td>
          <td role="cell" data-label="Tokens in" className={NUM}>
            {count(w.prompt_tokens)}
          </td>
          <td role="cell" data-label="Tokens out" className={NUM}>
            {count(w.completion_tokens)}
          </td>
          <td role="cell" data-label="Unpriced" className={NUM}>
            {count(w.unpriced_calls)}
          </td>
          <td role="cell" data-label="Cost" className={`${NUM} whitespace-nowrap`}>
            <CostBar part={w.cost_micros} max={dearest} />
            {formatMicros(w.cost_micros)}
          </td>
          <td role="cell" data-label="Share" className={NUM}>
            {shareOf(w.cost_micros, total.cost_micros)}
          </td>
        </tr>
      ))}
    </SpendTable>
  );
}

function RunTable(props: { spend: AiSpend }): JSX.Element {
  return (
    <SpendTable
      caption="Dearest runs"
      headers={['Run', 'Workflow', 'Calls', 'Tokens in', 'Tokens out', 'Cost']}
    >
      {props.spend.runs.map((r) => (
        <tr role="row" key={r.run_id} className={ROW}>
          <td role="cell" data-label="Run" className={`${CELL} font-mono text-xs`}>
            {/* A live simulation's calls are booked under its own id; there's no run to open. */}
            {r.run_id.startsWith('run_sim_') ? (
              <span>Simulation {r.run_id.slice('run_sim_'.length, 'run_sim_'.length + 8)}</span>
            ) : (
              <a href={hrefFor({ name: 'run', runId: r.run_id })}>{r.run_id}</a>
            )}
          </td>
          <td role="cell" data-label="Workflow" className={`${CELL} font-mono text-xs`}>
            {r.workflow_id}
          </td>
          <td role="cell" data-label="Calls" className={NUM}>
            {count(r.calls)}
          </td>
          <td role="cell" data-label="Tokens in" className={NUM}>
            {count(r.prompt_tokens)}
          </td>
          <td role="cell" data-label="Tokens out" className={NUM}>
            {count(r.completion_tokens)}
          </td>
          <td role="cell" data-label="Cost" className={NUM}>
            {formatMicros(r.cost_micros)}
          </td>
        </tr>
      ))}
    </SpendTable>
  );
}

function DayTable(props: { days: readonly DaySpendRow[] }): JSX.Element {
  const dearest = dearestOf(props.days);
  return (
    <SpendTable
      caption="Spend by day, UTC"
      headers={['Day', 'Calls', 'Cost', 'Relative']}
      scroll={false}
    >
      {props.days.map((d) => (
        <tr role="row" key={d.day} className={ROW}>
          <td role="cell" data-label="Day" className={CELL}>
            <time dateTime={d.day}>{DAY_LABEL.format(Date.parse(d.day))}</time>
          </td>
          <td role="cell" data-label="Calls" className={NUM}>
            {count(d.calls)}
          </td>
          <td role="cell" data-label="Cost" className={NUM}>
            {formatMicros(d.cost_micros)}
          </td>
          <td role="cell" data-label="Relative" className={`${CELL} w-40`}>
            <CostBar part={d.cost_micros} max={dearest} />
          </td>
        </tr>
      ))}
    </SpendTable>
  );
}

function ModelTable(props: { breakdown: AiSpendBreakdown }): JSX.Element {
  const { breakdown } = props;
  const total = breakdown.total.cost_micros;
  const dearest = dearestOf(breakdown.models);
  return (
    <SpendTable
      caption="Spend by model that answered, dearest first"
      headers={['Model', 'Calls', 'Tokens in', 'Tokens out', 'Unpriced', 'Cost', 'Share']}
    >
      {breakdown.models.map((m) => (
        <tr role="row" key={m.model} className={ROW}>
          <td role="cell" data-label="Model" className={`${CELL} font-mono text-xs`}>
            {m.model}
          </td>
          <td role="cell" data-label="Calls" className={NUM}>
            {count(m.calls)}
          </td>
          <td role="cell" data-label="Tokens in" className={NUM}>
            {count(m.prompt_tokens)}
          </td>
          <td role="cell" data-label="Tokens out" className={NUM}>
            {count(m.completion_tokens)}
          </td>
          <td role="cell" data-label="Unpriced" className={NUM}>
            {count(m.unpriced_calls)}
          </td>
          <td role="cell" data-label="Cost" className={`${NUM} whitespace-nowrap`}>
            <CostBar part={m.cost_micros} max={dearest} />
            {formatMicros(m.cost_micros)}
          </td>
          <td role="cell" data-label="Share" className={NUM}>
            {shareOf(m.cost_micros, total)}
          </td>
        </tr>
      ))}
    </SpendTable>
  );
}

function StepTable(props: { breakdown: AiSpendBreakdown }): JSX.Element {
  const { breakdown } = props;
  const total = breakdown.total.cost_micros;
  const dearest = dearestOf(breakdown.nodes);
  return (
    <SpendTable
      caption="Spend by step, dearest first"
      headers={['Step', 'Workflow', 'Calls', 'Cost', 'Share']}
    >
      {breakdown.nodes.map((n) => (
        <tr role="row" key={`${n.workflow_id}\u0000${n.node_id}`} className={ROW}>
          <td role="cell" data-label="Step" className={`${CELL} font-mono text-xs`}>
            {n.node_id}
          </td>
          <td role="cell" data-label="Workflow" className={`${CELL} font-mono text-xs`}>
            <a href={hrefFor({ name: 'workflow', workflowId: n.workflow_id })}>{n.workflow_id}</a>
          </td>
          <td role="cell" data-label="Calls" className={NUM}>
            {count(n.calls)}
          </td>
          <td role="cell" data-label="Cost" className={`${NUM} whitespace-nowrap`}>
            <CostBar part={n.cost_micros} max={dearest} />
            {formatMicros(n.cost_micros)}
          </td>
          <td role="cell" data-label="Share" className={NUM}>
            {shareOf(n.cost_micros, total)}
          </td>
        </tr>
      ))}
    </SpendTable>
  );
}

type Dim = 'workflow' | 'model' | 'step';
const DIMS: readonly (readonly [Dim, string])[] = [
  ['workflow', 'By workflow'],
  ['model', 'By model'],
  ['step', 'By step'],
];

/**
 * The preview's "Where it goes" (D-3215): one panel, one table at a time. By route is the
 * preview's third view; the ledger holds no route, so step (the console's own split) takes it.
 */
function WhereItGoes(props: {
  spend: AiSpend;
  split: ReturnType<typeof useAiSpendBreakdown>;
  dim: Dim;
  onDim: (dim: Dim) => void;
}): JSX.Element {
  const { dim } = props;
  const { split } = props;
  let body: JSX.Element;
  if (dim === 'workflow') body = <WorkflowTable spend={props.spend} />;
  // A failed split says so once, in the chart's panel, with the retry.
  else if (split.isError)
    body = (
      <p className={`m-0 text-sm text-fg-muted ${PANEL_PAD}`}>
        By model and by step come with the chart above.
      </p>
    );
  else if (split.data === undefined)
    body = (
      <div className={PANEL_PAD}>
        <Loading />
      </div>
    );
  else
    body =
      dim === 'model' ? (
        <ModelTable breakdown={split.data} />
      ) : (
        <StepTable breakdown={split.data} />
      );
  return (
    <Panel
      titleId="ai-where-title"
      title="Where it goes"
      actions={
        <div
          role="group"
          aria-label="Group by"
          className="inline-flex flex-wrap gap-0.5 rounded-control border border-border-strong bg-surface p-0.5"
        >
          {DIMS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={key === dim}
              className={`rounded-control border-0 px-2 py-0.5 text-sm ${
                key === dim ? 'bg-primary text-on-primary' : 'bg-transparent text-fg hover:bg-hover'
              }`}
              onClick={() => {
                props.onDim(key);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      }
      flush
    >
      {body}
    </Panel>
  );
}

const DAY_LABEL = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});

/** A split that failed to load: its own error and retry, while the totals stay. */
function SplitError(props: { split: ReturnType<typeof useAiSpendBreakdown> }): JSX.Element {
  return <ErrorBanner error={props.split.error} onRetry={() => void props.split.refetch()} />;
}

/** What the chart draws past today; the chart clamps it to the spend it draws (D-3214). */
function outlookOf(f: AiSpendForecast): MonthOutlook {
  return {
    monthEnd: f.month_end,
    projected: projectedTotal(f.total),
    low: f.total.low_micros,
    high: f.total.high_micros,
    budget: f.budgets.find((b) => b.scope === 'workspace')?.limit_micros ?? null,
  };
}

/**
 * The window's numbers (REQ-418): tiles, the day chart beside `aside`, then where the spend
 * went by workflow, model or step in one panel (D-3215), and the dearest runs.
 */
function Usage(props: {
  spend: AiSpend;
  params: URLSearchParams;
  aside: ReactNode;
  after: ReactNode;
  range: ReadableRange;
  gateway: boolean;
  dim: Dim;
  onDim: (dim: Dim) => void;
}): JSX.Element {
  const { spend } = props;
  // One read with the page's headline: the same query key, so no second call.
  const forecastQuery = useAiSpendForecast();
  const forecast = forecastQuery.data;
  const outlook = props.range === 'mtd' && forecast !== undefined ? outlookOf(forecast) : null;
  // The window split by UTC day, model and step (REQ-418 part four), read beside the roll-up.
  // Ends where the roll-up did: left open, the server's later "now" would count calls it can't.
  const bounds = new URLSearchParams(props.params);
  bounds.set('to', spend.to);
  const split = useAiSpendBreakdown(bounds);
  const days = split.data === undefined ? null : fillDays(split.data);
  const cut = cutLists(spend);
  return (
    <>
      <Tiles
        spend={spend}
        days={days}
        range={props.range}
        forecast={forecast}
        forecastFailed={forecastQuery.isError}
        gateway={props.gateway}
      />
      {spend.total.unpriced_calls > 0 && (
        <p className="m-0 text-sm text-fg-muted">
          Unpriced calls had no provider cost and no price for their model, so they add nothing to
          spend.
        </p>
      )}
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Panel
          titleId="ai-days-title"
          title="Cumulative spend against the budget"
          actions={
            days === null ? undefined : (
              <Legend
                actual={days.length > 0}
                forecast={drawsForecast(days, outlook)}
                range={drawsRange(days, outlook)}
                budget={outlook !== null && outlook.budget !== null}
              />
            )
          }
          flush
        >
          {split.isError ? (
            <div className={PANEL_PAD}>
              <SplitError split={split} />
            </div>
          ) : days === null ? (
            <div className={PANEL_PAD}>
              <Loading />
            </div>
          ) : (
            <>
              <div className="px-4 pt-4 pb-2">
                <SpendDays days={days} outlook={outlook} />
              </div>
              {/* The chart is for the eye; every day's figures are here for assistive tech. */}
              <div className="visually-hidden">
                <DayTable days={days} />
              </div>
            </>
          )}
        </Panel>
        {props.aside}
      </div>
      {cut !== null && (
        <p className="m-0 text-sm">
          Only the dearest {SPEND_LIST_MAX} {cut} are listed, so the rows may not add up to the
          total. The total counts every call.
        </p>
      )}
      <WhereItGoes spend={spend} split={split} dim={props.dim} onDim={props.onDim} />
      <Panel titleId="ai-runs-title" title="Dearest runs" flush>
        <RunTable spend={spend} />
      </Panel>
      {props.after}
    </>
  );
}

/**
 * Spend for one window (REQ-418 part one). Remounted per window by the page, so the window's
 * start belongs to one read and moving between windows never mixes two snapshots.
 */
export function AiUsage(props: {
  range: ReadableRange;
  gateway: boolean;
  /** What sits beside the day chart: insights, or the month. */
  aside?: ReactNode;
  /**
   * What follows Dearest runs (past weeks): shown only once this window's spend has loaded, so a
   * sign-in that can't read usage, or a read still loading, gets neither its panel nor its call.
   */
  after?: ReactNode;
  /** The Group by choice, kept by the page so a new window keeps it. */
  dim?: Dim;
  onDim?: (dim: Dim) => void;
}): JSX.Element {
  const { range } = props;
  const [params] = useState(() => usageParams(range, Date.now()));
  const spend = useAiSpend(params);
  if (spend.error instanceof ApiError && spend.error.status === 403) {
    return <p className="m-0 text-fg-muted">Your sign-in can&apos;t read AI usage.</p>;
  }
  const data = spend.data;
  return (
    <div className="grid min-w-0 content-start gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <p className="m-0 min-w-0 flex-[1_1_16rem] label-caps text-fg-muted">
          {USAGE_RANGES[range].label}
          {data !== undefined && (
            <span className="normal-case tracking-normal">
              {' '}
              · from <Time value={data.from} /> to <Time value={data.to} />
            </span>
          )}
        </p>
        {data !== undefined && data.total.calls > 0 && (
          <Button
            variant="secondary"
            onClick={() => {
              download(data, range);
            }}
          >
            Download CSV
          </Button>
        )}
      </div>
      {spend.isPending && <Loading />}
      {spend.error !== null && (
        <ErrorBanner error={spend.error} onRetry={() => void spend.refetch()} />
      )}
      {data !== undefined &&
        (data.total.calls === 0 ? (
          <>
            <EmptyState title="No AI spend in this window">
              AI steps book each model call here, with its tokens and cost, once they run.
            </EmptyState>
            {props.aside}
            {props.after}
          </>
        ) : (
          <Usage
            spend={data}
            params={params}
            aside={props.aside}
            after={props.after}
            range={range}
            gateway={props.gateway}
            dim={props.dim ?? 'workflow'}
            onDim={props.onDim ?? (() => undefined)}
          />
        ))}
    </div>
  );
}

const LEAD_TONE = {
  ok: 'text-success-text',
  warn: 'text-status-waiting-approval-fg',
  over: 'text-danger-text',
  none: '',
} as const;

/** The page's headline from the month's forecast (D-2490); nothing until it loads. */
function Lead(): JSX.Element | null {
  const q = useAiSpendForecast();
  if (q.data === undefined) return null;
  const lead = leadText(q.data);
  return (
    <p data-lead="" className="m-0 max-w-4xl text-xl font-semibold text-balance">
      <span className={LEAD_TONE[lead.tone]}>{lead.verdict}</span>
      {lead.rest}
    </p>
  );
}

/**
 * `#/ai/usage` for a signed-in session (REQ-418): spend when the api serves it, production with
 * `RELAY_COST_LEDGER` on, and a plain line otherwise, so no call goes to a route that is 404.
 */
export function AiUsagePage(props: {
  search: AiUsageSearch;
  onChange: (search: AiUsageSearch) => void;
}): JSX.Element {
  const flags = useBootFlagsQuery();
  const range = parseUsageRange(props.search.range);
  const on = flags.data !== undefined && costLedgerEnabled(flags.data);
  const [dim, setDim] = useState<Dim>('workflow');
  return (
    <section aria-labelledby="ai-usage-title" className="grid min-w-0 content-start gap-4">
      {/* The preview's head (D-3214): the page's name as the eyebrow, the month's sentence as
          the headline, and the window and budgets at the far end. */}
      <div data-page-header="" className="flex flex-wrap items-end gap-x-4 gap-y-2">
        <div className="grid min-w-0 flex-[1_1_24rem] gap-1">
          <div data-eyebrow="" className="flex flex-wrap gap-x-1 label-caps text-fg-muted">
            <h1 id="ai-usage-title" tabIndex={-1} className="m-0 label-caps font-normal">
              AI usage
            </h1>
            <span aria-hidden="true">·</span>
            <span>Usage and cost · all providers</span>
          </div>
          {on && <Lead />}
        </div>
        {on && (
          <div className="flex flex-wrap items-center gap-3 text-sm">
            <WindowPicker
              range={range}
              onRange={(next) => {
                props.onChange({ range: next });
              }}
            />
            <a
              className={buttonClass('secondary')}
              href={hrefFor({ name: 'settings', page: 'ai' })}
            >
              Budgets and routes
            </a>
          </div>
        )}
      </div>
      {flags.isPending ? (
        <Loading />
      ) : flags.isError ? (
        <ErrorBanner error={flags.error} onRetry={() => void flags.refetch()} />
      ) : costLedgerEnabled(flags.data) ? (
        <>
          <AiUsage
            key={range}
            range={range}
            gateway={aiGatewayEnabled(flags.data)}
            aside={aiInsightsEnabled(flags.data) ? <SpendInsights /> : null}
            after={aiInsightsEnabled(flags.data) ? <PastWeeks /> : null}
            dim={dim}
            onDim={setDim}
          />
          <SpendForecast />
          {spendAnomaliesEnabled(flags.data) && <SpendAnomalies />}
        </>
      ) : (
        <FeatureOff
          name="Usage and cost"
          what="What AI steps spend, by workflow, model and day, with budgets and a month-end forecast."
        >
          The AI usage page is off. It needs the production profile with RELAY_COST_LEDGER on.
        </FeatureOff>
      )}
    </section>
  );
}
