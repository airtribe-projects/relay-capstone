import type { JSX } from 'react';
import type { SystemHealth } from '@relay/contract';
import { hrefFor } from '../app/router.js';
import { buttonClass } from '../components/button.js';
import { Duration } from '../components/duration.js';
import { EmptyState } from '../components/empty-state.js';
import { ErrorBanner } from '../components/error-banner.js';
import { ChevronRight, ICON } from '../components/icons.js';
import { Loading } from '../components/loading.js';
import { Panel, PANEL_PAD } from '../components/panel.js';
import { RelativeTime } from '../components/relative-time.js';
import { StatusChip } from '../components/status-chip.js';
import { useRecentRuns } from '../hooks/use-overview.js';
import { useSystemHealth } from '../hooks/use-system-health.js';

/** How many runs the Recent runs table shows; "All runs" goes on to the rest. */
const RECENT_ROWS = 10;

// Cells never break inside a word; a long run id is cut with an ellipsis instead.
const CELL = 'px-4 py-2.5 align-middle whitespace-nowrap';
const HEAD = `${CELL} label-caps text-left font-medium text-fg-muted`;

/** The preview's live chip: a running-tone dot and "live", since the table polls. */
function LiveChip(): JSX.Element {
  return (
    <span className="inline-flex h-5.5 items-center gap-1.5 rounded-control bg-status-running-bg px-2 text-xs font-medium text-status-running-fg">
      <span aria-hidden="true" className="size-1.5 rounded-control bg-status-running-dot" />
      live
    </span>
  );
}

/**
 * Recent runs as the preview's table panel (D-3198): status, run, workflow, when it started and
 * how long it took, newest first, with a live chip and an "All runs" ghost link in the head.
 */
export function RecentRuns(): JSX.Element {
  const recent = useRecentRuns();
  const rows = recent.data?.runs.slice(0, RECENT_ROWS) ?? [];
  return (
    <Panel
      titleId="recent-title"
      title="Recent runs"
      flush
      actions={
        <>
          <LiveChip />
          <a
            href={hrefFor({ name: 'runs', workflowId: null })}
            className={buttonClass('ghost', 'px-2 text-sm')}
          >
            All runs
            <ChevronRight {...ICON} size={14} />
          </a>
        </>
      }
    >
      {recent.isPending && (
        <div className={PANEL_PAD}>
          <Loading />
        </div>
      )}
      {recent.error !== null && <ErrorBanner error={recent.error} look="callout" />}
      {recent.isSuccess && rows.length === 0 && (
        <div className={PANEL_PAD}>
          <EmptyState title="No runs yet">
            Publish a workflow and start a run from its page, or send its webhook.
          </EmptyState>
        </div>
      )}
      {rows.length > 0 && (
        <div className="table-scroll" role="region" aria-label="Recent runs table" tabIndex={0}>
          <table className="w-full text-sm">
            <thead className="border-b border-border">
              <tr>
                <th scope="col" className={HEAD}>
                  Status
                </th>
                <th scope="col" className={HEAD}>
                  Run
                </th>
                <th scope="col" className={HEAD}>
                  Workflow
                </th>
                <th scope="col" className={`${HEAD} max-sm:hidden`}>
                  Started
                </th>
                <th scope="col" className={`${HEAD} text-right`}>
                  Duration
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((r) => (
                <tr key={r.run_id} className="hover:bg-bg">
                  <td className={CELL}>
                    <StatusChip status={r.status} labelled />
                  </td>
                  <td className={`${CELL} font-mono text-xs`}>
                    <a
                      href={hrefFor({ name: 'run', runId: r.run_id })}
                      title={r.run_id}
                      className="block max-w-40 truncate"
                    >
                      {r.run_id}
                    </a>
                  </td>
                  <td className={`${CELL} font-medium`}>
                    <span className="block max-w-56 truncate" title={r.workflow_name}>
                      {r.workflow_name}
                    </span>
                  </td>
                  <td className={`${CELL} font-mono text-xs text-fg-muted max-sm:hidden`}>
                    <RelativeTime value={r.started_at} now={recent.dataUpdatedAt} empty="—" />
                  </td>
                  <td className={`${CELL} text-right font-mono text-xs tabular-nums`}>
                    <Duration ms={r.duration_ms} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

function detail(health: SystemHealth, check: string, key: string): unknown {
  return health.checks.find((c) => c.name === check)?.details[key];
}

/** The per-worker rows `/ops/health` lists: the lease owner and the version it announced. */
function workersOf(health: SystemHealth): { owner: string; version: string | null }[] {
  const list = detail(health, 'workers', 'workers');
  if (!Array.isArray(list)) return [];
  return list.flatMap((w: unknown) => {
    const owner: unknown = typeof w === 'object' && w !== null ? Reflect.get(w, 'owner') : null;
    const version: unknown = typeof w === 'object' && w !== null ? Reflect.get(w, 'version') : null;
    return typeof owner === 'string'
      ? [{ owner, version: typeof version === 'string' ? version : null }]
      : [];
  });
}

const count = (value: unknown): number | null => (typeof value === 'number' ? value : null);

/**
 * The preview's Queue and workers panel (D-3199), for admins in production: jobs due now, the
 * live workers and their versions from `GET /ops/health`, and a callout when leases were
 * reclaimed after a worker stopped. Read once per visit like System health, never polled.
 */
export function QueueAndWorkers(): JSX.Element {
  const q = useSystemHealth();
  const health = q.data;
  const due = health === undefined ? null : count(detail(health, 'queue', 'due'));
  const reclaimed = health === undefined ? null : count(detail(health, 'leases', 'reclaimed'));
  const workers = health === undefined ? [] : workersOf(health);
  return (
    <Panel
      titleId="queue-title"
      title="Queue and workers"
      actions={
        <span className="inline-flex h-5.5 items-center rounded-control border border-border px-2 font-mono text-xs text-fg-muted">
          Postgres · SKIP LOCKED
        </span>
      }
    >
      {q.isPending && <Loading />}
      {q.error !== null && <ErrorBanner error={q.error} look="callout" />}
      {health !== undefined && (
        <>
          <p className="m-0 flex items-baseline gap-2">
            <span className="font-mono text-2xl font-medium tabular-nums">{due ?? '–'}</span>
            <span className="text-sm text-fg-muted">
              {due === 1 ? 'job due now' : 'jobs due now'}
            </span>
          </p>
          <table className="w-full text-xs">
            <thead className="border-b border-border">
              <tr>
                <th scope="col" className="py-1.5 text-left label-caps font-medium text-fg-muted">
                  Worker
                </th>
                <th scope="col" className="py-1.5 text-right label-caps font-medium text-fg-muted">
                  Version
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {workers.length === 0 ? (
                <tr>
                  <td colSpan={2} className="py-1.5 text-fg-muted">
                    No live worker: nothing will run.
                  </td>
                </tr>
              ) : (
                workers.map((w) => (
                  <tr key={w.owner}>
                    <td className="py-1.5 font-mono">{w.owner}</td>
                    <td className="py-1.5 text-right font-mono text-fg-muted">
                      {w.version ?? 'not announced'}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
          {reclaimed !== null && reclaimed > 0 && (
            // The preview's accent callout: a hairline box, a 2 px rule on the leading edge.
            <p className="m-0 rounded-control border border-border border-l-2 border-l-accent bg-info-subtle px-3.5 py-3 text-sm">
              {reclaimed === 1 ? '1 lease was' : `${String(reclaimed)} leases were`} reclaimed after
              a worker stopped, and the runs went on with the same step keys.
            </p>
          )}
        </>
      )}
    </Panel>
  );
}
