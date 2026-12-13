import { lazy, Suspense, useEffect, useRef, useState, type JSX, type ReactNode } from 'react';
import type { RunSummary, Stats } from '@relay/contract';
import {
  fillColumns,
  OVERVIEW_RANGE_KEYS,
  type Column,
  OVERVIEW_RANGES,
  overviewSearch,
  type OverviewRange,
} from '../app/overview-range.js';
import { useAnnounce } from '../app/announcer.js';
import { hrefFor } from '../app/router.js';
import { useSignedIn, useWorkspaceRole } from '../app/use-signed-in.js';
import { useView } from '../app/view.js';
import { explainRunError } from '../copy/errors.js';
import { stringifySearch } from '../app/search.js';
import { formatMicros } from '../app/ai-request-filter.js';
import { Button, buttonClass } from '../components/button.js';
import { EmptyState } from '../components/empty-state.js';
import { ErrorBanner } from '../components/error-banner.js';
import { Loading } from '../components/loading.js';
import { RelativeTime } from '../components/relative-time.js';
import { STATUS_ICONS, StatusChip } from '../components/status-chip.js';
import { Check, CircleDot, CircleX, Hand, ICON, Plus, TriangleAlert } from '../components/icons.js';
import { AttentionRow } from '../components/attention-row.js';
import { Badge } from '../components/badge.js';
import {
  useAcknowledgeRun,
  useAttentionRuns,
  useOverviewStats,
  usePreviousStats,
  useRecentRuns,
  useWaitingApprovals,
} from '../hooks/use-overview.js';
import { useAiSpendForecast } from '../hooks/use-ai-spend.js';
import { useAiUsageNav, useBootFlagsQuery, useSpendAnomaliesGate } from '../hooks/use-profile.js';
import { ForecastSummary } from './ai-forecast-panel.js';
import { GettingStartedPanel } from './getting-started-panel.js';
import { CountUp } from '../motion/count-up.js';
import { useChangeFlash } from '../motion/use-change-flash.js';
import { useOpenSpendAnomalies } from './spend-anomaly-panel.js';
import { PageHeader } from '../components/page-header.js';
import { Spark } from '../components/spark.js';
import { Panel, PANEL_LIST, PANEL_PAD, PANEL_ROW } from '../components/panel.js';
import { RunsLegend } from '../charts/runs-legend.js';

// The chart is the charts chunk (REQ-244): only this page loads it.
const RunsChart = lazy(async () => {
  const module = await import('../charts/runs-chart.js');
  return { default: module.RunsChart };
});

const COUNT = new Intl.NumberFormat();

/** The preview's danger callout: a hairline box, a 2 px rule on the leading edge, a tint. */
const CALLOUT_DANGER =
  'rounded-control border border-border border-l-2 border-l-danger-solid bg-danger-subtle px-3.5 py-3 text-danger-text';

/** How many rows each list on the page shows; each links on to its full list. */
const ATTENTION_ROWS = 5;
const RECENT_ROWS = 10;

/** The runs list over the same range, optionally narrowed to some statuses (REQ-246). */
function runsHref(range: OverviewRange, status?: string): string {
  return `#/runs${stringifySearch({ range, ...(status === undefined ? {} : { status }) })}`;
}

function approvalHref(approvalId: string): string {
  return `#/approvals${stringifySearch({ approval: approvalId })}`;
}

/**
 * One KPI. `value` is what it shows, as text: when a poll changes it the tile tints once
 * (REQ-357), or says "updated" under reduced motion. Only the first reveal counts up.
 */
function Tile(props: {
  label: string;
  /** Null while unknown. */
  value: string | null;
  clock: Clock;
  children: ReactNode;
  detail?: ReactNode;
  /** The range's trend under the number. */
  spark?: ReactNode;
  /** The change against the window before (D-2285). */
  change?: ReactNode;
}): JSX.Element {
  const { value } = props;
  const { stamp, since } = props.clock;
  // Only a poll's change is news: the value it replaces must itself have been fetched since the
  // range was shown, so cached numbers and the first read after them just appear. A new range
  // or a failed read remounts the tiles (Tiles' key), which clears any "updated" mark too.
  const [seen, setSeen] = useState({ value, stamp, changes: 0 });
  if (seen.value !== value || seen.stamp !== stamp) {
    const news =
      seen.value !== null && value !== null && seen.value !== value && seen.stamp > since;
    setSeen({ value, stamp, changes: seen.changes + (news ? 1 : 0) });
  }
  const { ref, updated } = useChangeFlash<HTMLDivElement>(String(seen.changes));
  return (
    <div
      ref={ref}
      // Joined tiles (D-2283): each draws its top and left hairline and sits a pixel up and left,
      // so the strip's own border hides the outer ones whichever way the row wraps.
      className="relative -mt-px -ml-px grid content-start gap-1 border-t border-l border-border px-4 pt-3.5 pb-3"
    >
      <dt className="label-caps text-fg-muted">{props.label}</dt>
      <dd className="m-0 font-mono text-2xl font-medium tabular-nums [&_a]:text-fg">
        {props.children}
      </dd>
      {updated && <dd className="m-0 text-xs text-fg-muted">updated</dd>}
      {/* One line held from the first paint, so the tile doesn't grow when the prior window's
          numbers arrive after its own (D-3022). */}
      {props.change !== undefined && props.change !== null && (
        <dd data-change-line="" className="m-0 min-h-4 truncate font-mono text-xs text-fg-muted">
          {props.change}
        </dd>
      )}
      {props.detail !== undefined && <dd className="m-0 text-xs text-fg-muted">{props.detail}</dd>}
      {props.spark !== undefined && <dd className="m-0">{props.spark}</dd>}
    </div>
  );
}

/** Each bucket's share of ended runs that succeeded; a bucket with none keeps the last share. */
function successRates(columns: readonly Column[]): number[] {
  const rate = (c: Column): number | null => {
    const ended = c.by_status.succeeded + c.by_status.failed + c.by_status.cancelled;
    return ended === 0 ? null : c.by_status.succeeded / ended;
  };
  // Starts from the first bucket that has one, so an empty start isn't drawn as 100%; a range
  // with no ended run draws no line at all.
  const first = columns.map(rate).find((r) => r !== null);
  if (first === undefined) return [];
  let last = first;
  return columns.map((c) => {
    last = rate(c) ?? last;
    return last;
  });
}

/**
 * Percent change. From nothing to something has no percentage, so it is "from 0"; nothing to
 * nothing is no change.
 */
function percentChange(now: number, before: number): number | 'from_zero' {
  if (before === 0) return now === 0 ? 0 : 'from_zero';
  return ((now - before) / before) * 100;
}

const CHANGE = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

/**
 * A tile's change against the window before (D-2285): an arrow and the size, green when it
 * moved the good way and red when it moved the bad way, then what it is compared with. The
 * arrow is hidden from screen readers, who hear "up" or "down" instead; colour is never the
 * only cue, since the arrow and the words carry the direction too.
 */
function Change(props: {
  delta: number | 'from_zero';
  unit: string;
  good: 'up' | 'down';
  versus: string;
}): JSX.Element {
  const { delta } = props;
  const amount = delta === 'from_zero' ? null : CHANGE.format(Math.abs(delta));
  if (amount === '0') return <>no change {props.versus}</>;
  const size = amount === null ? 'from 0' : `${amount}${props.unit}`;
  const up = delta === 'from_zero' || delta > 0;
  const good = up === (props.good === 'up');
  return (
    <>
      <span
        data-change={good ? 'good' : 'bad'}
        className={good ? 'text-success-text' : 'text-danger-text'}
      >
        <span aria-hidden="true">{up ? '▲' : '▼'} </span>
        <span className="visually-hidden">{up ? 'up ' : 'down '}</span>
        {size}
      </span>{' '}
      {props.versus}
    </>
  );
}

/**
 * The page's headline, as in the app preview (D-3195): what waits on people and what failed,
 * in one sentence, with the counts in the status colours. It is the page's h1; the browser tab
 * keeps "Overview · Relay".
 */
function Headline(props: { stats: Stats; range: OverviewRange }): JSX.Element {
  const waiting = props.stats.approvals_pending;
  const failed = props.stats.runs.by_status.failed;
  return (
    <span data-lead="">
      {waiting === 0 ? (
        'No approval waits for a decision. '
      ) : (
        <>
          <span className="text-status-waiting-approval-fg">
            {COUNT.format(waiting)} {waiting === 1 ? 'approval waits' : 'approvals wait'}
          </span>{' '}
          for a decision.{' '}
        </>
      )}
      {failed === 0 ? (
        `No run failed in the last ${OVERVIEW_RANGES[props.range].label}.`
      ) : (
        <>
          <span className="text-danger-text">
            {COUNT.format(failed)} {failed === 1 ? 'run' : 'runs'} failed
          </span>{' '}
          in the last {OVERVIEW_RANGES[props.range].label}.
        </>
      )}
    </span>
  );
}

const CLOCK = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** The preview's eyebrow: the environment, the range and when the numbers were read. */
function eyebrowText(
  profile: string | undefined,
  range: OverviewRange,
  updatedAt: number | null,
): string {
  return [
    profile === undefined ? undefined : profile.charAt(0).toUpperCase() + profile.slice(1),
    `Last ${OVERVIEW_RANGES[range].label}`,
    updatedAt === null ? undefined : `updated ${CLOCK.format(updatedAt)}`,
  ]
    .filter((part) => part !== undefined)
    .join(' · ');
}

function Unknown(): JSX.Element {
  return (
    <>
      <span aria-hidden="true">–</span>
      <span className="visually-hidden">unknown</span>
    </>
  );
}

/** When the shown numbers were fetched, and what this range already had when it was shown. */
interface Clock {
  stamp: number;
  since: number;
}

/**
 * A value and its unit, the unit set small as in the preview ("96.7 %", "3.4 s"). The unit is
 * plain text, so a screen reader still hears "3.4 s".
 */
function Measure(props: { value: string; unit: string }): JSX.Element {
  return (
    <>
      {props.value}
      <small className="ml-0.5 text-sm font-normal text-fg-subtle">{props.unit}</small>
    </>
  );
}

const ONE_DECIMAL = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 });

/** A duration as a short value and unit: ms under a second, seconds under a minute, then min. */
function durationParts(ms: number): { value: string; unit: string } {
  if (ms < 1000) return { value: COUNT.format(ms), unit: 'ms' };
  if (ms < 60_000) return { value: ONE_DECIMAL.format(ms / 1000), unit: 's' };
  return { value: ONE_DECIMAL.format(ms / 60_000), unit: 'min' };
}

/** A tile's number as a link whose hit area covers the whole tile, as the preview's tiles do. */
function TileLink(props: { href: string; label: string; children: ReactNode }): JSX.Element {
  return (
    <a
      href={props.href}
      className="text-fg no-underline after:absolute after:inset-0 after:content-[''] hover:underline"
    >
      {props.children}
      <span className="visually-hidden">{props.label}</span>
    </a>
  );
}

/**
 * The preview's five KPI tiles (D-3196): runs, success rate, waiting on people, p95 duration
 * and AI spend (tokens until the cost ledger is on). Each shows a dash while unknown, so the
 * grid never jumps; failures moved to the headline, chart and Needs attention.
 */
function Tiles(props: {
  stats: Stats | undefined;
  /** The chart's columns, for the tiles' trend lines; empty while unknown. */
  columns: readonly Column[];
  /** The same numbers for the window before, when known. */
  previous: Stats | null;
  range: OverviewRange;
  clock: Clock;
  /** The visit's first numbers count up once (ADR-0013); a later range just shows them. */
  countUp: boolean;
  /** The month's AI spend in dollars where the ledger is on; null shows tokens. */
  spend: { monthToDate: string | null } | null;
}): JSX.Element {
  const { stats, range, clock, countUp, columns, previous, spend } = props;
  const totals = columns.map((c) => c.total);
  const rates = successRates(columns);
  // Short, so the line fits a tile on one row, as in the preview: "vs prior 24h".
  const versus = `vs prior ${OVERVIEW_RANGES[range].short}`;
  const before = stats === undefined ? null : previous;
  const count = (n: number): JSX.Element => (
    <CountUp value={n} format={(v) => COUNT.format(v)} run={countUp} />
  );
  const p95 = stats?.duration_ms.p95;
  return (
    <dl className="m-0 grid grid-cols-[repeat(auto-fit,minmax(10.5rem,1fr))] overflow-hidden rounded-control border border-border bg-surface shadow-card max-sm:grid-cols-2">
      <Tile
        label="Runs"
        value={stats === undefined ? null : String(stats.runs.total)}
        clock={clock}
        spark={<Spark values={totals} />}
        change={
          before !== null &&
          stats !== undefined && (
            <Change
              delta={percentChange(stats.runs.total, before.runs.total)}
              unit="%"
              good="up"
              versus={versus}
            />
          )
        }
      >
        {stats === undefined ? (
          <Unknown />
        ) : (
          <TileLink href={runsHref(range)} label=" runs, open the list">
            {count(stats.runs.total)}
          </TileLink>
        )}
      </Tile>
      <Tile
        label="Success rate"
        value={stats === undefined ? null : String(stats.success_rate)}
        clock={clock}
        spark={<Spark values={rates} tone="success" />}
        change={
          before !== null &&
          stats?.success_rate != null &&
          before.success_rate !== null && (
            <Change
              delta={(stats.success_rate - before.success_rate) * 100}
              unit=" pt"
              good="up"
              versus={versus}
            />
          )
        }
      >
        {stats === undefined || stats.success_rate === null ? (
          <Unknown />
        ) : (
          <Measure value={ONE_DECIMAL.format(stats.success_rate * 100)} unit="%" />
        )}
      </Tile>
      <Tile
        label="Waiting on people"
        value={stats === undefined ? null : String(stats.approvals_pending)}
        clock={clock}
        detail="Right now, whatever the range"
      >
        {stats === undefined ? (
          <Unknown />
        ) : (
          <TileLink
            href={hrefFor({ name: 'approvals' })}
            label=" approvals waiting, open the inbox"
          >
            {count(stats.approvals_pending)}
          </TileLink>
        )}
      </Tile>
      <Tile
        label="p95 duration"
        value={p95 === undefined || p95 === null ? null : String(p95)}
        clock={clock}
        detail="Start to finish, waits included"
        change={
          before !== null &&
          p95 !== undefined &&
          p95 !== null &&
          before.duration_ms.p95 !== null && (
            <Change
              delta={percentChange(p95, before.duration_ms.p95)}
              unit="%"
              good="down"
              versus={versus}
            />
          )
        }
      >
        {p95 === undefined || p95 === null ? <Unknown /> : <Measure {...durationParts(p95)} />}
      </Tile>
      {spend === null ? (
        <Tile
          label="AI tokens"
          value={stats === undefined ? null : String(stats.ai_tokens_used)}
          clock={clock}
          detail="Dollars come with the usage ledger"
        >
          {stats === undefined ? <Unknown /> : count(stats.ai_tokens_used)}
        </Tile>
      ) : (
        <Tile
          label="AI spend"
          value={spend.monthToDate}
          clock={clock}
          detail={
            stats === undefined
              ? 'This month'
              : `This month · ${COUNT.format(stats.ai_tokens_used)} tokens in range`
          }
        >
          {spend.monthToDate === null ? (
            <Unknown />
          ) : (
            <TileLink href={hrefFor({ name: 'ai_usage' })} label=" AI spend, open usage and cost">
              {formatMicros(spend.monthToDate)}
            </TileLink>
          )}
        </Tile>
      )}
    </dl>
  );
}

function RangePicker(props: { range: OverviewRange }): JSX.Element {
  return (
    // The preview's segmented control: short mono keys, hairlines between, the current in ink.
    <nav
      aria-label="Range"
      className="inline-flex flex-none overflow-hidden rounded-control border border-border-strong"
    >
      {OVERVIEW_RANGE_KEYS.map((key, i) => {
        const current = key === props.range;
        return (
          <a
            key={key}
            href={`#/${stringifySearch(overviewSearch(key))}`}
            aria-current={current ? 'true' : undefined}
            className={`inline-flex h-7.5 items-center px-2.5 font-mono text-xs no-underline ${
              i > 0 ? 'border-l border-border' : ''
            } ${current ? 'bg-primary text-on-primary' : 'text-fg-muted hover:bg-hover'}`}
          >
            {OVERVIEW_RANGES[key].short}
          </a>
        );
      })}
    </nav>
  );
}

/** A list row's icon square in its status colours (D-2285); literal classes for Tailwind. */
const QUEUED_TONE = 'bg-status-queued-bg text-status-queued-fg';
const ICON_TONE: Readonly<Record<string, string>> = {
  queued: QUEUED_TONE,
  running: 'bg-status-running-bg text-status-running-fg',
  waiting_approval: 'bg-status-waiting-approval-bg text-status-waiting-approval-fg',
  succeeded: 'bg-status-succeeded-bg text-status-succeeded-fg',
  failed: 'bg-status-failed-bg text-status-failed-fg',
  cancelled: 'bg-status-cancelled-bg text-status-cancelled-fg',
};

/**
 * One row of a panel list, laid out like the app preview's (D-2285): a status-coloured icon
 * square, the title over a muted line, and the status chip (and any action) at the far end.
 * The icon repeats the chip, so it is hidden from screen readers.
 */
function ListRow(props: {
  status: string;
  title: ReactNode;
  sub: ReactNode;
  action?: ReactNode;
}): JSX.Element {
  const Icon = STATUS_ICONS[props.status] ?? CircleDot;
  return (
    <li
      data-row=""
      className={`grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 ${PANEL_ROW}`}
    >
      <span
        aria-hidden="true"
        className={`row-span-2 grid size-7 place-items-center rounded-control ${ICON_TONE[props.status] ?? QUEUED_TONE}`}
      >
        <Icon {...ICON} size={16} />
      </span>
      <span className="min-w-0 font-medium">{props.title}</span>
      <span className="justify-self-end">
        <StatusChip status={props.status} labelled />
      </span>
      <span className="col-start-2 min-w-0 text-xs text-fg-muted">{props.sub}</span>
      {props.action !== undefined && <span className="justify-self-end">{props.action}</span>}
    </li>
  );
}

/** A run's id, error and age, the muted line under its name. */
function RunSub(props: { run: RunSummary; now: number }): JSX.Element {
  const { run, now } = props;
  const simple = useView() === 'simple';
  return (
    <>
      <span className="font-mono">{run.run_id}</span>
      {' · '}
      {/* The engine's message can read "limits.max_steps (12)", so Simple gives the plain title. */}
      {run.error === null
        ? null
        : simple
          ? explainRunError(run.error.code).title
          : run.error.message}
      {run.error !== null && ', '}
      <RelativeTime value={run.created_at} now={now} />
    </>
  );
}

function RunItem(props: { run: RunSummary; now: number }): JSX.Element {
  const { run, now } = props;
  const href = hrefFor({ name: 'run', runId: run.run_id });
  return (
    <ListRow
      status={run.status}
      title={<a href={href}>{run.workflow_name}</a>}
      sub={<RunSub run={run} now={now} />}
    />
  );
}

/**
 * What needs a person: the oldest approvals waiting, then runs that failed or were cancelled,
 * newest first. In production a run stays until someone acknowledges it (REQ-372); elsewhere it
 * leaves the list when it leaves the range.
 */
function Attention(props: { range: OverviewRange }): JSX.Element {
  const approvals = useWaitingApprovals();
  const boot = useBootFlagsQuery();
  // Unknown until the flags answer; a failed read keeps the range list, which every api serves.
  const acknowledgeable = boot.isPending ? undefined : boot.data?.profile === 'production';
  const runs = useAttentionRuns(props.range, acknowledgeable);
  // Open spend flags (REQ-598), only where the api serves them; a failed read is no all-clear.
  const anomalies = useOpenSpendAnomalies(useSpendAnomaliesGate(useSignedIn()));
  const acknowledge = useAcknowledgeRun();
  const announce = useAnnounce();
  const title = useRef<HTMLHeadingElement>(null);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  // Where focus goes once the acknowledged run's row is gone: the next row's button, or the title.
  const focusAfter = useRef<{ gone: string; next: string | null } | null>(null);
  const waiting = approvals.data?.approvals.slice(0, ATTENTION_ROWS) ?? [];
  const ended = runs.data?.runs.slice(0, ATTENTION_ROWS) ?? [];
  const loading = approvals.isPending || boot.isPending || runs.isPending || anomalies.loading;

  useEffect(() => {
    const pending = focusAfter.current;
    if (pending === null || runs.data?.runs.some((r) => r.run_id === pending.gone) !== false)
      return;
    focusAfter.current = null;
    const target = pending.next === null ? undefined : buttons.current.get(pending.next);
    (target ?? title.current)?.focus();
  }, [runs.data]);

  function onAcknowledge(run: RunSummary): void {
    const at = ended.findIndex((r) => r.run_id === run.run_id);
    // Set before sending: the cache drops the row before this call's own callbacks run.
    focusAfter.current = {
      gone: run.run_id,
      next: (ended[at + 1] ?? ended[at - 1])?.run_id ?? null,
    };
    acknowledge.mutate(run.run_id, {
      onSuccess: () => {
        announce('acknowledge', `Acknowledged ${run.workflow_name}, run ${run.run_id}`);
      },
      onError: () => {
        focusAfter.current = null;
      },
    });
  }

  const shown = waiting.length + ended.length;
  return (
    <Panel
      titleId="attention-title"
      title="Needs attention"
      titleRef={title}
      flush
      actions={
        shown > 0 && (
          <Badge
            tone="none"
            size="none"
            className="min-w-5 bg-status-waiting-approval-bg px-1.5 text-center font-mono text-xs text-status-waiting-approval-fg tabular-nums"
          >
            {shown}
            <span className="visually-hidden"> shown</span>
          </Badge>
        )
      }
    >
      {approvals.error !== null && <ErrorBanner error={approvals.error} look="callout" />}
      {runs.error !== null && <ErrorBanner error={runs.error} look="callout" />}
      {acknowledge.error !== null && <ErrorBanner error={acknowledge.error} look="callout" />}
      {loading && (
        <div className={PANEL_PAD}>
          <Loading />
        </div>
      )}
      {/* Only when both lists answered: a failed one is not an all-clear. */}
      {approvals.isSuccess && runs.isSuccess && anomalies.clear && shown === 0 && (
        <p className={`m-0 text-sm text-fg-muted ${PANEL_PAD}`}>
          {acknowledgeable === true
            ? 'Nothing needs attention: no approval is waiting and every failed or cancelled run has been acknowledged.'
            : `Nothing needs attention: no approval is waiting and no run failed or was cancelled in the last ${OVERVIEW_RANGES[props.range].label}.`}
        </p>
      )}
      {/* One list, as in the preview (D-3197): approvals oldest first, then ended runs newest first. */}
      {shown > 0 && (
        <ul className={PANEL_LIST}>
          {waiting.map((a) => (
            <AttentionRow
              key={a.id}
              tone="waiting"
              icon={Hand}
              href={approvalHref(a.id)}
              title={a.message === '' ? a.id : a.message}
              sub={
                <>
                  {a.workflow_id} · waiting since{' '}
                  <RelativeTime value={a.created_at} now={approvals.dataUpdatedAt} />
                </>
              }
              chip={<StatusChip status="waiting_approval" labelled />}
            />
          ))}
          {ended.map((r) => (
            <AttentionRow
              key={r.run_id}
              tone="failed"
              icon={r.status === 'failed' ? TriangleAlert : CircleX}
              href={hrefFor({ name: 'run', runId: r.run_id })}
              title={r.workflow_name}
              sub={<RunSub run={r} now={runs.dataUpdatedAt} />}
              chip={<StatusChip status={r.status} labelled />}
              action={
                acknowledgeable === true && (
                  // The console's own Acknowledge (REQ-372), kept as a ghost icon button.
                  <Button
                    variant="ghost"
                    className="size-7 px-0"
                    title="Acknowledge"
                    aria-label={`Acknowledge ${r.workflow_name}, run ${r.run_id}`}
                    ref={(el) => {
                      if (el === null) buttons.current.delete(r.run_id);
                      else buttons.current.set(r.run_id, el);
                    }}
                    disabled={acknowledge.isPending && acknowledge.variables === r.run_id}
                    onClick={() => {
                      onAcknowledge(r);
                    }}
                  >
                    <Check {...ICON} size={16} />
                  </Button>
                )
              }
            />
          ))}
        </ul>
      )}
      {shown > 0 && (
        <p className={`m-0 flex flex-wrap gap-x-4 border-t border-border text-sm ${PANEL_PAD}`}>
          {waiting.length > 0 && <a href={hrefFor({ name: 'approvals' })}>All approvals waiting</a>}
          {ended.length > 0 && (
            <a href={runsHref(props.range, 'failed,cancelled')}>All failed or cancelled runs</a>
          )}
        </p>
      )}
      {anomalies.view}
    </Panel>
  );
}

function RecentRuns(): JSX.Element {
  const recent = useRecentRuns();
  const rows = recent.data?.runs.slice(0, RECENT_ROWS) ?? [];
  return (
    <Panel titleId="recent-title" title="Recent runs" flush>
      {recent.isPending && (
        <div className={PANEL_PAD}>
          <Loading />
        </div>
      )}
      {recent.error !== null && <ErrorBanner error={recent.error} />}
      {recent.isSuccess && rows.length === 0 && (
        <div className={PANEL_PAD}>
          <EmptyState title="No runs yet">
            Publish a workflow and start a run from its page, or send its webhook.
          </EmptyState>
        </div>
      )}
      {rows.length > 0 && (
        <>
          <ul className={PANEL_LIST}>
            {rows.map((r) => (
              <RunItem key={r.run_id} run={r} now={recent.dataUpdatedAt} />
            ))}
          </ul>
          <a
            href={hrefFor({ name: 'runs', workflowId: null })}
            className={`block border-t border-border text-sm ${PANEL_PAD}`}
          >
            All runs
          </a>
        </>
      )}
    </Panel>
  );
}

/** The chart figure's rendered height (caption, readout, plot, axis, notes, table toggle), held while it loads. */
const CHART_HEIGHT = 'min-h-[21rem]';

/**
 * Whether the Needs attention panel's reads have answered or failed (D-3022). Same queries as
 * `Attention`, which TanStack dedupes; a failed read counts as settled.
 */
function useAttentionSettled(range: OverviewRange): boolean {
  const approvals = useWaitingApprovals();
  const boot = useBootFlagsQuery();
  const runs = useAttentionRuns(
    range,
    boot.isPending ? undefined : boot.data?.profile === 'production',
  );
  const anomalies = useOpenSpendAnomalies(useSpendAnomaliesGate(useSignedIn()));
  return !(approvals.isPending || boot.isPending || runs.isPending || anomalies.loading);
}

/**
 * The signed-in home (REQ-248): KPI tiles and a runs-by-status chart for the chosen range from
 * one `GET /stats`, then what needs attention and the newest runs. The range is in the URL
 * (`#/?range=7d`). A stats failure blanks the tiles and the chart and says so; the lists still
 * work. A token tab never renders this: its home stays v1's workflows list.
 */
export function OverviewPage(props: { range: OverviewRange }): JSX.Element {
  const { range } = props;
  const stats = useOverviewStats(range);
  // After a failed poll the old numbers stay cached, but the page no longer vouches for them.
  const known = stats.data !== undefined && !stats.isError ? stats.data : undefined;
  const shownRange = known?.range ?? range;
  const { bucket, label } = OVERVIEW_RANGES[shownRange];
  const previous = usePreviousStats(shownRange, known?.now ?? null);
  const chartLabel = `Runs created in the last ${label}, per ${bucket}`;
  // Only where the usage page is linked: a signed-in session in production with the ledger on.
  const showSpend = useAiUsageNav(useSignedIn());
  const forecast = useAiSpendForecast(showSpend);
  const role = useWorkspaceRole();
  const builds = role === 'editor' || role === 'admin' || role === 'owner';
  const profile = useBootFlagsQuery().data?.profile;
  const title = useRef<HTMLHeadingElement>(null);
  // Once the top row has settled the lower sections stay, even while a new range reads again.
  const attentionSettled = useAttentionSettled(range);
  const [lowerShown, setLowerShown] = useState(false);
  if (!lowerShown && !stats.isPending && attentionSettled) setLowerShown(true);
  // The chart grows on its first reveal only; after the range changes, a new chart fades in.
  const stamp = known === undefined ? 0 : stats.dataUpdatedAt;
  // What this range had when it was shown (a cache hit or nothing); only later reads are polls.
  const [armed, setArmed] = useState({ range: shownRange, at: stamp });
  if (armed.range !== shownRange) setArmed({ range: shownRange, at: stamp });
  // Losing the numbers starts the tiles afresh, so a value back after a failed read isn't news.
  const [lost, setLost] = useState({ times: 0, known: known !== undefined });
  if (lost.known !== (known !== undefined)) {
    setLost({ times: lost.times + (known === undefined ? 1 : 0), known: known !== undefined });
  }
  // The page's first chart grows; a chart for another range fades in (REQ-357). Decided when a
  // range's chart first shows, so the prop never changes under a mounted chart.
  const [entrance, setEntrance] = useState<{ range: OverviewRange; kind: 'grow' | 'fade' } | null>(
    null,
  );
  if (known !== undefined && entrance?.range !== shownRange) {
    setEntrance({ range: shownRange, kind: entrance === null ? 'grow' : 'fade' });
  }
  // The last column holds whichever is later, the api's window end or this clock, so runs a
  // slower client clock hasn't reached yet still have a column.
  const columns =
    known === undefined
      ? []
      : fillColumns(
          known.stats.series,
          known.stats.from,
          Math.max(known.now, Date.parse(known.stats.to) - 1),
          bucket,
        );
  return (
    <section aria-labelledby="overview-title" className="grid gap-4">
      <PageHeader
        titleId="overview-title"
        title={
          // Holds two lines on a phone and one from sm, so the tiles stay put when the sentence
          // replaces "Overview"; a failed read keeps "Overview" and the status line says why.
          <span
            data-lead-slot={known === undefined ? '' : undefined}
            className="block min-h-14 text-pretty sm:min-h-7"
          >
            {known === undefined ? 'Overview' : <Headline stats={known.stats} range={shownRange} />}
          </span>
        }
        headingRef={title}
        // The range and time of the numbers on screen, which stay until a new range answers.
        eyebrow={eyebrowText(profile, shownRange, known === undefined ? null : known.now)}
        actions={
          <>
            <RangePicker range={range} />
            {builds && (
              <a href={hrefFor({ name: 'new_workflow' })} className={buttonClass('primary')}>
                <Plus {...ICON} />
                New workflow
              </a>
            )}
          </>
        }
      />
      {/* Mounted from the start, so a screen reader announces the text when it appears. */}
      {/* The preview's callout, in the danger tone (D-3197), only while it has something to say. */}
      <p role="status" className={`m-0 text-sm empty:hidden ${CALLOUT_DANGER}`}>
        {stats.isError
          ? 'The numbers for this range couldn’t load, so the tiles and chart are blank. The lists below still work.'
          : null}
      </p>
      <Tiles
        key={`${shownRange}:${String(lost.times)}`}
        stats={known?.stats}
        range={shownRange}
        clock={{ stamp, since: armed.range === shownRange ? armed.at : stamp }}
        countUp={entrance?.range === shownRange && entrance.kind === 'grow'}
        columns={columns}
        previous={previous.data ?? null}
        spend={
          showSpend ? { monthToDate: forecast.data?.total.month_to_date_micros ?? null } : null
        }
      />
      {/* The chart and what needs attention side by side on a wide screen (D-2164): the list
          says which runs the chart's failures are. */}
      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <Panel
          titleId="runs-chart-title"
          title={`Runs by status, per ${bucket}`}
          actions={<RunsLegend />}
        >
          {known === undefined ? (
            stats.isPending && (
              <div className={CHART_HEIGHT}>
                <Loading />
              </div>
            )
          ) : (
            <Suspense
              fallback={
                <div className={CHART_HEIGHT}>
                  <Loading />
                </div>
              }
            >
              <RunsChart
                key={shownRange}
                entrance={entrance?.range === shownRange ? entrance.kind : 'grow'}
                label={chartLabel}
                bucket={bucket}
                columns={columns}
              />
            </Suspense>
          )}
        </Panel>
        <Attention range={range} />
      </div>
      {/* Below the numbers, so a returning team sees its runs first (D-2164). Mounted from the
          start so their reads go out when they always did, but shown only once the top row has
          settled, so nothing already painted is pushed down (D-3022). */}
      <div
        data-lower-sections=""
        hidden={!lowerShown}
        className={lowerShown ? 'contents' : undefined}
      >
        <GettingStartedPanel
          onHidden={() => {
            title.current?.focus();
          }}
        />
        {showSpend && <ForecastSummary />}
        <RecentRuns />
      </div>
    </section>
  );
}
