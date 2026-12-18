import { useState, type JSX } from 'react';
import type { RunSummary } from '@relay/contract';
import {
  isFiltered,
  rangeStart,
  SLOW_RUN_MS,
  type RunFilter,
  type TimeRange,
} from '../app/run-filter.js';
import { useAnnounceChange } from '../app/announcer.js';
import { hrefFor } from '../app/router.js';
import { runListChange } from '../app/run-list-change.js';
import { useHeldRows } from '../app/held-rows.js';
import { Badge } from '../components/badge.js';
import { Button, buttonClass } from '../components/button.js';
import { Duration } from '../components/duration.js';
import { EmptyState } from '../components/empty-state.js';
import { ConceptHelp } from '../components/concept-help.js';
import { TeachingEmptyState } from '../components/teaching-empty-state.js';
import { EMPTY_STATES } from '../copy/copy.js';
import { ErrorBanner } from '../components/error-banner.js';
import { LiveStatusChip } from '../components/live-status-chip.js';
import { RelativeTime } from '../components/relative-time.js';
import {
  RangeSegments,
  fromIdPrefix,
  RunSearch,
  RunViews,
  SaveViewButton,
  SortMenu,
  type RunPreset,
} from '../components/runs-head.js';
import { FiltersSheet, RunsFacets, type Held } from '../components/runs-rail.js';
import { useRunCounts, useRunHistory } from '../hooks/use-runs.js';
import { useSavedViews } from '../hooks/use-saved-views.js';
import { TableSkeleton } from '../components/table-skeleton.js';
import { useRowEntrance } from '../motion/use-row-entrance.js';
import { useChangeFlash } from '../motion/use-change-flash.js';
import { ContextualHint } from '../components/contextual-hint.js';
import { useBootFlagsQuery } from '../hooks/use-profile.js';
import { shortRunId, StepProgress } from '../components/run-cells.js';
import { retryLabel, retryOf } from '../app/run-retry.js';
import { stepCountsOf } from '../app/run-steps.js';
import { useView } from '../app/view.js';
import { explainRunError } from '../copy/errors.js';
import { PageHeader } from '../components/page-header.js';
import { Panel, PANEL_PAD } from '../components/panel.js';
import { FailureGroups } from '../components/failure-groups.js';
import { useFailureRoutingOn } from '../hooks/use-failure-groups.js';
// Under 768 px each row is a card: cells stack, each led by its column name.
const CELL =
  'max-md:flex max-md:gap-2 max-md:border-0 max-md:py-0.5 max-md:before:w-24 ' +
  'max-md:before:shrink-0 max-md:before:text-fg-muted max-md:before:content-[attr(data-label)]';

const WINDOW_PHRASE: Readonly<Record<TimeRange, string>> = {
  '1h': 'last hour',
  '24h': 'last 24 hours',
  '7d': 'last 7 days',
  '30d': 'last 30 days',
};

// The skeleton's header, in the list's column order (D-2351); Steps only in production.
const RUN_COLUMNS = ['Status', 'Run', 'Workflow', 'Started', 'Duration', 'Trigger'];

/** The app preview's quick views above the list (D-2360). */
const PRESETS: readonly RunPreset[] = [
  { key: 'all', label: 'All runs', status: [], slow: false },
  { key: 'waiting', label: 'Waiting on people', status: ['waiting_approval'], slow: false },
  { key: 'failed', label: 'Failed', status: ['failed'], slow: false },
  { key: 'slow', label: 'Slower than 1 min', status: [], slow: true },
];

const LIVE = new Set(['running', 'waiting_approval']);

function byDuration(rows: RunSummary[]): RunSummary[] {
  return [...rows].sort((a, b) => (b.duration_ms ?? -1) - (a.duration_ms ?? -1));
}

/** One run; a poll that changes its status flashes the row once (REQ-352). */
function RunRow(props: {
  run: RunSummary;
  now: number;
  entering: boolean;
  /** Shown by "Show N new runs": tints once as it lands (D-2270). */
  arrived: boolean;
  /** Production lists carry step counts (REQ-227), so they get the Steps column. */
  steps: boolean;
}): JSX.Element {
  const { run } = props;
  const counts = props.steps ? stepCountsOf(run) : null;
  const { ref, updated } = useChangeFlash<HTMLTableRowElement>(run.status);
  const retry = retryOf(run);
  const label = retry === null ? null : retryLabel(retry, props.now);
  const simple = useView() === 'simple';
  const href = hrefFor({ name: 'run', runId: run.run_id });
  // Unfinished runs show their time so far, muted, as the preview does.
  const elapsed =
    run.duration_ms === null && run.started_at !== null && LIVE.has(run.status)
      ? props.now - Date.parse(run.started_at)
      : null;
  return (
    <tr
      role="row"
      ref={ref}
      data-arrived={props.arrived ? '' : undefined}
      // The whole row opens the run, as in the preview; the id link stays the keyboard target.
      onClick={(e) => {
        if (e.target instanceof Element && e.target.closest('a, button') !== null) return;
        // A modified click is for a new tab or window; only the id link offers that.
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        if (window.getSelection()?.isCollapsed === false) return;
        window.location.hash = href;
      }}
      className={`cursor-pointer max-md:block max-md:rounded-control max-md:border max-md:border-border max-md:p-2 ${props.entering ? 'row-enter' : ''} ${props.arrived ? 'row-arrive' : ''}`}
    >
      <td role="cell" data-label="Status" className={CELL}>
        <span className="grid justify-items-start gap-0.5">
          <LiveStatusChip status={run.status} labelled mark="dot" />
          {updated && <span className="text-xs text-fg-muted">updated</span>}
          {/* With motion cut the tint doesn't play, so the row says it is new instead. */}
          {props.arrived && (
            <span className="hidden text-xs text-fg-muted motion-cut:inline">new</span>
          )}
          {/* The error code is a second line on failed rows only (D-3200). */}
          {run.error !== null &&
            run.status === 'failed' &&
            (simple ? (
              // The Simple view (REQ-359) reads the error's plain title; the code is Developer.
              <span className="text-xs text-fg-muted">{explainRunError(run.error.code).title}</span>
            ) : (
              <span className="font-mono text-xs text-fg-muted">{run.error.code}</span>
            ))}
          {retry !== null && label !== null && (
            <span className="text-xs text-fg-muted">
              {`Retrying ${retry.node_id}: ${label.attempt} `}
              <time dateTime={retry.next_attempt_at} title={`${retry.next_attempt_at} (UTC)`}>
                {label.when}
              </time>
            </span>
          )}
        </span>
      </td>
      <td role="cell" data-label="Run" className={`${CELL} md:whitespace-nowrap`}>
        {simple ? (
          // The Simple view (REQ-359) keeps ids out of sight; the link's name still carries it.
          <a href={href}>
            Open run<span className="visually-hidden"> {run.run_id}</span>
          </a>
        ) : (
          // The preview's short mono id; the whole id is the link's name and its hover title.
          <a
            href={href}
            title={run.run_id}
            className="font-mono text-xs text-fg-muted no-underline hover:underline"
          >
            <span aria-hidden="true">{shortRunId(run.run_id)}</span>
            <span className="visually-hidden">{run.run_id}</span>
          </a>
        )}
      </td>
      <td role="cell" data-label="Workflow" className={CELL}>
        <span className="block max-w-70 truncate font-medium" title={run.workflow_name}>
          {run.workflow_name}
        </span>
        {/* The Developer view keeps the workflow id (REQ-359); the preview's name-only is Simple. */}
        {!simple && (
          <span className="block font-mono text-xs text-fg-muted md:whitespace-nowrap">
            {run.workflow_id}
          </span>
        )}
      </td>
      {/* How long ago, the exact time on hover (REQ-242). */}
      <td
        role="cell"
        data-label="Started"
        className={`${CELL} font-mono text-xs text-fg-muted md:whitespace-nowrap`}
      >
        <RelativeTime value={run.started_at} now={props.now} />
      </td>
      <td
        role="cell"
        data-label="Duration"
        className={`${CELL} md:text-right md:whitespace-nowrap`}
      >
        {elapsed === null || !Number.isFinite(elapsed) ? (
          <Duration ms={run.duration_ms} />
        ) : (
          <span className="text-fg-muted">
            <Duration ms={Math.max(0, elapsed)} />
          </span>
        )}
      </td>
      <td role="cell" data-label="Trigger" className={`${CELL} md:whitespace-nowrap`}>
        <Badge tone="neutral" className="inline-flex h-5.5 items-center px-2! font-mono">
          {run.trigger_type}
        </Badge>
      </td>
      {props.steps && (
        <td role="cell" data-label="Steps" className={`${CELL} md:whitespace-nowrap`}>
          {counts !== null && (
            <StepProgress
              total={counts.total}
              succeeded={counts.succeeded}
              failed={run.status === 'failed'}
            />
          )}
        </td>
      )}
    </tr>
  );
}

/**
 * Failure groups count every failed run in the window for at most one workflow (REQ-238), so
 * they show only when the list asks for exactly that: failed status and no other filter.
 */
function groupable(filter: RunFilter): boolean {
  return (
    filter.status.length === 1 &&
    filter.status[0] === 'failed' &&
    filter.trigger === null &&
    (filter.idPrefix ?? '') === '' &&
    !filter.retrying &&
    !filter.slow
  );
}

/**
 * The v2 runs list for a signed-in session (REQ-246): status and trigger facets with counts
 * for the time range, an id search, a created-time range, sort, saved views and load more,
 * every filter in the URL. Remounted for each filter set, so the window's start and the
 * frozen pages belong to one query.
 */
export function RunsExplorer(props: {
  filter: RunFilter;
  /** The filters as a URL query (`?…`), empty when none. */
  query: string;
  onChange: (filter: RunFilter) => void;
  /** The open sheet or Sort menu, held by the route so a filter change keeps it open (D-3202). */
  held: Held;
}): JSX.Element {
  const { onChange } = props;
  // Only the production api reads the retrying and slow filters (REQ-369, REQ-227); elsewhere a
  // link's flag is moot.
  const boot = useBootFlagsQuery();
  const production = boot.data?.profile === 'production';
  const failureRouting = useFailureRoutingOn();
  // The duration filter has no index of its own, so the slow view always gets a window, a
  // hand-written link included (D-2360).
  const filter = !production
    ? { ...props.filter, retrying: false, slow: false }
    : props.filter.slow && props.filter.range === null
      ? { ...props.filter, range: '24h' as const }
      : props.filter;
  // A link asking for retrying or slow runs waits for the profile, so it never shows the whole
  // list first; a failed read holds it too, until Try again reads the profile.
  const needsProfile = props.filter.retrying || props.filter.slow;
  const settled = !(needsProfile && boot.data === undefined);
  const profileFailed = needsProfile && boot.data === undefined && boot.isError;
  // The window is fixed at mount; the range itself can wait on the profile (the slow default).
  const [mountedAt] = useState(() => Date.now());
  const from = filter.range === null ? null : rangeStart(filter.range, mountedAt);
  const history = useRunHistory(
    {
      workflowId: filter.workflowId,
      status: filter.status,
      trigger: filter.trigger,
      createdFrom: from,
      idPrefix: filter.idPrefix,
      ...(filter.retrying ? { retrying: true } : {}),
      ...(filter.slow ? { minDurationMs: SLOW_RUN_MS } : {}),
    },
    settled,
  );
  // GET /stats counts every workflow, so a one-workflow list shows none rather than wrong ones.
  const counts = useRunCounts(filter.workflowId === null ? from : null);
  const views = useSavedViews('relay.views.runs');
  // On a phone the facets open in a sheet, so the list starts on the first screen (D-3026, D-3202).
  const sheetOpen = props.held.value.open === 'sheet';
  const filtersOn =
    filter.status.length + (filter.trigger === null ? 0 : 1) + (filter.retrying ? 1 : 0);

  const { first } = history;
  useAnnounceChange(
    'runs',
    first.isFetchedAfterMount ? first.data?.runs : undefined,
    runListChange,
  );
  const rows = filter.sort === 'longest' ? byDuration(history.rows) : history.rows;
  const held = useHeldRows(rows, first.data?.runs, filter.sort);
  const entering = useRowEntrance(held.visible.map((r) => r.run_id));
  const [arrived, setArrived] = useState<ReadonlySet<string>>(() => new Set());
  const showNew = (): void => {
    const shown = new Set(held.visible.map((r) => r.run_id));
    setArrived(new Set(rows.filter((r) => !shown.has(r.run_id)).map((r) => r.run_id)));
    held.reveal();
  };
  const byStatus = counts.data?.runs.by_status;
  const byTrigger: Partial<Record<string, number>> | undefined = counts.data?.runs.by_trigger;

  const clear = (): void => {
    onChange({
      ...filter,
      status: [],
      trigger: null,
      range: null,
      idPrefix: null,
      retrying: false,
      slow: false,
    });
  };
  const columns = production ? [...RUN_COLUMNS, 'Steps'] : RUN_COLUMNS;
  const facetsAs = (layout: 'side' | 'column'): JSX.Element => (
    <RunsFacets
      layout={layout}
      filter={filter}
      onChange={onChange}
      production={production}
      byStatus={byStatus}
      byTrigger={byTrigger}
      countsError={counts.isError}
      query={props.query}
      views={views}
    />
  );
  // The slow view needs production's duration filter; it is the one preset left out elsewhere.
  const presets = production ? PRESETS : PRESETS.filter((p) => !p.slow);

  // The count of the window, as the app preview's eyebrow, once /stats has it (D-2351). The
  // page remounts per filter set, so the counts always belong to this window.
  const total = filter.range === null || counts.isError ? undefined : counts.data?.runs.total;
  const eyebrow =
    filter.workflowId !== null
      ? 'One workflow'
      : total === undefined || filter.range === null
        ? 'Every workflow'
        : `${String(total)} run${total === 1 ? '' : 's'} in the ${WINDOW_PHRASE[filter.range]}`;
  return (
    <section aria-labelledby="runs-title" className="@container">
      <PageHeader
        titleId="runs-title"
        title={filter.workflowId === null ? 'Runs' : `Runs of ${filter.workflowId}`}
        eyebrow={eyebrow}
        help={<ConceptHelp term="Run" look="ghost" />}
        actions={
          <>
            <RangeSegments
              range={filter.range}
              onRange={(range) => {
                onChange({ ...filter, range });
              }}
            />
            <SaveViewButton query={isFiltered(filter) ? props.query : ''} onSave={views.save} />
          </>
        }
      />
      <ContextualHint screen="runs" heading={() => document.getElementById('runs-title')} />
      {filter.workflowId !== null && (
        <p>
          <a href={hrefFor({ name: 'runs', workflowId: null })}>Show runs of every workflow</a>
        </p>
      )}
      <div className="mt-4">
        <RunViews presets={presets} filter={filter} onChange={onChange} grouping={failureRouting} />
      </div>
      {/*
        A filter bar above the list on a narrow page (D-2163); from 64rem of page a column
        beside it, as the app preview lays Runs out (D-2351).
      */}
      <div className="mt-4 grid gap-4 @5xl:grid-cols-[13rem_minmax(0,1fr)] @5xl:items-start @5xl:gap-6">
        <aside
          aria-label="Filters"
          className="grid content-start gap-2 border-b border-border pb-3 @5xl:border-b-0 @5xl:pb-0"
        >
          <FiltersSheet held={props.held} on={filtersOn}>
            {facetsAs('column')}
          </FiltersSheet>
          {/* Narrow, the facets live in the sheet alone, so the page never holds two copies. */}
          {!sheetOpen && (
            <div className="grid content-start gap-2 @max-2xl:hidden @5xl:gap-5">
              {facetsAs('side')}
            </div>
          )}
        </aside>
        <div className="grid min-w-0 content-start gap-3">
          {/* Failed runs only: their errors grouped above the list (D-2275). */}
          {failureRouting && groupable(filter) && from !== null && filter.range !== null && (
            <FailureGroups from={from} range={filter.range} workflowId={filter.workflowId} />
          )}
          <Panel
            titleId="run-list-title"
            // The preview's list head is the search and the count; the panel keeps its name.
            title={<span className="visually-hidden">Matching runs</span>}
            flush
            actions={
              <>
                <RunSearch
                  initial={fromIdPrefix(filter.idPrefix)}
                  onSearch={(idPrefix) => {
                    onChange({ ...filter, idPrefix });
                  }}
                />
                {isFiltered(filter) && (
                  <Button variant="link" className="text-xs" onClick={clear}>
                    Clear filters
                  </Button>
                )}
                <SortMenu filter={filter} onChange={onChange} held={props.held} />
                {first.isSuccess && (
                  <span className="font-mono text-xs text-fg-muted tabular-nums">
                    {`${String(held.visible.length)}${history.hasMore ? '+' : ''} run${held.visible.length === 1 && !history.hasMore ? '' : 's'}`}
                  </span>
                )}
              </>
            }
          >
            <div className={`grid gap-3 empty:hidden ${PANEL_PAD}`}>
              {profileFailed && (
                <ErrorBanner error={boot.error} onRetry={() => void boot.refetch()} />
              )}
              {first.isPending && !profileFailed && <TableSkeleton columns={columns} />}
              {first.isError && <ErrorBanner error={first.error} />}
              {first.isSuccess &&
                rows.length === 0 &&
                !isFiltered(filter) &&
                filter.workflowId === null && <TeachingEmptyState copy={EMPTY_STATES.runs} />}
              {first.isSuccess &&
                rows.length === 0 &&
                !isFiltered(filter) &&
                filter.workflowId !== null && (
                  <EmptyState
                    title="No runs of this workflow yet"
                    action={
                      <a
                        href={hrefFor({ name: 'workflow', workflowId: filter.workflowId })}
                        className={buttonClass('secondary')}
                      >
                        Open the workflow
                      </a>
                    }
                  >
                    A run starts when its trigger fires or someone presses Run now.
                  </EmptyState>
                )}
              {first.isSuccess && rows.length === 0 && isFiltered(filter) && (
                <EmptyState
                  title="No matching runs"
                  action={
                    <Button variant="secondary" onClick={clear}>
                      Clear filters
                    </Button>
                  }
                >
                  No run matches these filters.
                </EmptyState>
              )}
              {held.fresh > 0 && (
                <Button variant="secondary" className="justify-self-start" onClick={showNew}>
                  {`Show ${String(held.fresh)} new run${held.fresh === 1 ? '' : 's'}`}
                </Button>
              )}
            </div>
            {rows.length > 0 && (
              // The shell wraps anywhere for 320 px reflow (REQ-256). Beside the facets that let
              // the table shrink its columns below their words ("Queue/d", #642), so from md up
              // cells break only between words and a long id scrolls the table instead.
              <div
                className="table-scroll max-md:p-2"
                role="region"
                aria-label="Run list"
                tabIndex={0}
              >
                <table role="table" className="max-md:block md:wrap-break-word">
                  <caption className="visually-hidden">
                    {filter.sort === 'longest'
                      ? `Runs, longest first among the ${String(held.visible.length)} loaded`
                      : 'Runs, newest first'}
                  </caption>
                  <thead role="rowgroup" className="max-md:sr-only">
                    <tr role="row">
                      <th role="columnheader" scope="col">
                        Status
                      </th>
                      <th role="columnheader" scope="col">
                        Run
                      </th>
                      <th role="columnheader" scope="col">
                        Workflow
                      </th>
                      <th role="columnheader" scope="col">
                        Started
                      </th>
                      <th role="columnheader" scope="col" className="md:text-right">
                        Duration
                      </th>
                      <th role="columnheader" scope="col">
                        Trigger
                      </th>
                      {production && (
                        <th role="columnheader" scope="col">
                          Steps
                        </th>
                      )}
                    </tr>
                  </thead>
                  <tbody role="rowgroup" className="max-md:grid max-md:gap-2">
                    {held.visible.map((run) => (
                      <RunRow
                        key={run.run_id}
                        run={run}
                        now={history.first.dataUpdatedAt}
                        entering={entering.has(run.run_id)}
                        arrived={arrived.has(run.run_id)}
                        steps={production}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className={`grid gap-3 border-t border-border empty:hidden ${PANEL_PAD}`}>
              {history.loadMoreError !== null && <ErrorBanner error={history.loadMoreError} />}
              {history.hasMore && (
                <Button
                  variant="secondary"
                  className="justify-self-start"
                  onClick={history.loadMore}
                  disabled={history.loadingMore}
                >
                  {history.loadingMore ? 'Loading more...' : 'Load more'}
                </Button>
              )}
            </div>
          </Panel>
        </div>
      </div>
    </section>
  );
}
