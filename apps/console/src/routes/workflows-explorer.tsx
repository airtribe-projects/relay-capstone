import { useState, type JSX } from 'react';
import type { Project, WorkflowStatsRow } from '@relay/contract';
import { projectPath, projectRows } from '../app/project-tree.js';
import { hrefFor } from '../app/router.js';
import { stringifySearch } from '../app/search.js';
import { formatRate, runsHref } from '../app/workflow-stats.js';
import { Button, buttonClass } from '../components/button.js';
import { Duration } from '../components/duration.js';
import { TeachingEmptyState } from '../components/teaching-empty-state.js';
import { EMPTY_STATES } from '../copy/copy.js';
import { ErrorBanner } from '../components/error-banner.js';
import { ConceptHelp } from '../components/concept-help.js';
import { RelativeTime } from '../components/relative-time.js';
import { StatusChip } from '../components/status-chip.js';
import { useWorkspaceRole } from '../app/use-signed-in.js';
import { ExamplesActions } from '../components/examples-actions.js';
import { useExamples } from '../hooks/use-examples.js';
import {
  examplesEnabled,
  nlCompilerEnabled,
  useBootFlags,
  useBootFlagsQuery,
} from '../hooks/use-profile.js';
import { useProjects } from '../hooks/use-projects.js';
import { hourlyOf } from '../app/hourly-runs.js';
import { HourBars } from '../components/hour-bars.js';
import { useWorkflowPages, useWorkflowStats } from '../hooks/use-workflow-console.js';
import { PageHeader } from '../components/page-header.js';
import { Panel, PANEL_PAD } from '../components/panel.js';
import {
  Folder,
  ICON,
  LayoutTemplate,
  Plus,
  Search,
  Sparkles,
  Workflow,
} from '../components/icons.js';
import { TableSkeleton } from '../components/table-skeleton.js';
import { useRowEntrance } from '../motion/use-row-entrance.js';

// Under 768 px each row is a card: cells stack, each led by its column name (as the runs list).
const CELL =
  'max-md:flex max-md:gap-2 max-md:border-0 max-md:py-0.5 max-md:before:w-28 ' +
  'max-md:before:shrink-0 max-md:before:text-fg-muted max-md:before:content-[attr(data-label)]';

const WORKFLOW_COLUMNS = ['Workflow', 'Status', 'Runs, 24 h', 'Success', 'p95', 'Last run'];

const STATUS_FILTERS = { any: 'Any status', published: 'Published', draft: 'Draft' } as const;
type StatusFilter = keyof typeof STATUS_FILTERS;
const isStatusFilter = (v: string): v is StatusFilter => v in STATUS_FILTERS;

// The preview's toolbar controls: a 32 px field and a quiet select beside it (D-3314).
const TOOL = 'min-h-8 rounded-control border border-border-strong bg-surface px-2 text-sm text-fg';

/** The 24-hour cells; unknown while the stats load or after they fail, which a line explains. */
function StatCells(props: {
  workflowId: string;
  row: WorkflowStatsRow | undefined;
  known: boolean;
  now: number;
}): JSX.Element {
  const { workflowId, row, known, now } = props;
  if (!known) {
    return (
      <>
        {['Runs, 24 h', 'Success', 'p95', 'Last run'].map((label) => (
          <td key={label} data-label={label} className={CELL}>
            <span aria-hidden="true">–</span>
            <span className="visually-hidden">unknown</span>
          </td>
        ))}
      </>
    );
  }
  const failed = row?.runs.by_status.failed ?? 0;
  const p95 = row?.duration_ms.p95 ?? null;
  const rate = row?.success_rate ?? null;
  const hours = row === undefined ? null : hourlyOf(row);
  return (
    <>
      <td role="cell" data-label="Runs, 24 h" className={`${CELL} tabular-nums`}>
        <span className="flex flex-wrap items-center gap-x-2">
          {hours !== null && <HourBars hours={hours} />}
          {/* Plain figures as in the preview; still a link to the filtered runs. */}
          <a href={runsHref(workflowId)} className="text-fg no-underline hover:underline">
            {row?.runs.total ?? 0}{' '}
            <span className="visually-hidden">runs of {workflowId} in 24 hours</span>
          </a>
          {failed > 0 && (
            <a href={runsHref(workflowId, 'failed')} className="text-xs text-danger-text">
              {failed} failed <span className="visually-hidden">runs of {workflowId}</span>
            </a>
          )}
        </span>
      </td>
      {/* Below 90% the rate takes the danger ink, as the preview marks a struggling flow. */}
      <td
        role="cell"
        data-label="Success"
        className={`${CELL} md:text-right font-mono text-xs tabular-nums ${rate !== null && rate < 0.9 ? 'text-danger-text' : ''}`}
      >
        {formatRate(rate)}
      </td>
      <td role="cell" data-label="p95" className={`${CELL} md:text-right font-mono text-xs`}>
        {p95 === null ? '–' : <Duration ms={p95} />}
      </td>
      <td role="cell" data-label="Last run" className={`${CELL} text-xs text-fg-muted`}>
        <RelativeTime value={row?.last_run_at ?? null} now={now} empty="none in 24 h" />
      </td>
    </>
  );
}

/** "7 workflows · 5 published", as the preview's eyebrow; "+" while more pages remain. */
function countLine(workflows: readonly { status: string }[], more: boolean): string {
  const plus = more ? '+' : '';
  const published = workflows.filter((w) => w.status === 'published').length;
  return `${String(workflows.length)}${plus} workflow${workflows.length === 1 && !more ? '' : 's'} · ${String(published)}${plus} published`;
}

// One step in per level; the api allows five (PROJECT_MAX_DEPTH).
const INDENT = ['@5xl:ps-3', '@5xl:ps-6', '@5xl:ps-9', '@5xl:ps-12', '@5xl:ps-15'] as const;

const folderHref = (project: string | undefined, nested = false): string =>
  `#/workflows${stringifySearch({ project, nested: nested ? '1' : undefined })}`;

/**
 * The preview's project rail (REQ-451, D-3314): All workflows, then every project as a folder,
 * nested by level, the open one marked. The open list's count sits on its row; a project's own
 * count would need a read per project, so only the open one shows it.
 */
function ProjectTree(props: {
  projects: readonly Project[];
  current: Project | undefined;
  nested: boolean;
  count: string | null;
}): JSX.Element {
  const { projects, current, nested, count } = props;
  const row =
    'flex min-h-8 items-center gap-2 rounded-control px-2 text-sm text-fg-muted no-underline hover:bg-subtle hover:text-fg aria-[current=page]:bg-subtle aria-[current=page]:font-medium aria-[current=page]:text-fg';
  const tally = (here: boolean) =>
    here && count !== null ? (
      <>
        <span aria-hidden="true" className="ml-auto font-mono text-2xs text-fg-subtle tabular-nums">
          {count}
        </span>
        <span className="sr-only">{`, ${count} workflows`}</span>
      </>
    ) : null;
  return (
    <div className="grid gap-2">
      <nav aria-label="Project folders">
        {/* A wrapping row of chips until the rail has room, as the preview's phone list. */}
        <ul className="m-0 flex list-none flex-wrap gap-1 p-0 @5xl:grid @5xl:gap-px">
          <li>
            <a
              href={folderHref(undefined)}
              aria-current={current === undefined ? 'page' : undefined}
              className={row}
            >
              <Workflow {...ICON} />
              All workflows
              {tally(current === undefined)}
            </a>
          </li>
          {projectRows(projects).map(({ project, level }) => {
            // A nested folder says where it sits, since the indent alone is only visual.
            const parents = projectPath(projects, project.id).slice(0, -1);
            return (
              <li key={project.id} className={INDENT[level - 1] ?? INDENT[INDENT.length - 1]}>
                <a
                  href={folderHref(project.id, nested)}
                  aria-current={project.id === current?.id ? 'page' : undefined}
                  className={row}
                >
                  <Folder {...ICON} />
                  <span className="min-w-0 truncate">
                    {project.name}
                    {parents.length > 0 && (
                      <span className="sr-only">
                        {`, in ${parents.map((p) => p.name).join(' / ')}`}
                      </span>
                    )}
                  </span>
                  {tally(project.id === current?.id)}
                </a>
              </li>
            );
          })}
        </ul>
      </nav>
      {current !== undefined && (
        <a href={folderHref(current.id, !nested)} className="justify-self-start px-2 text-xs">
          {nested ? 'Show only this project’s workflows' : 'Include nested projects'}
        </a>
      )}
    </div>
  );
}

/**
 * The workflows list for a signed-in session (REQ-250): every workflow, newest first in pages of
 * 50, with its last 24 hours of runs from `GET /stats/workflows` (D-410), refreshed every 30 s.
 * Counts link to the runs list filtered the same way. A stats failure leaves the list usable and
 * says so. Where projects are on (REQ-451), the list can open one project, alone or with its
 * nested projects, and shows the projects inside it as folders.
 */
export function WorkflowsExplorer(props: {
  project?: string | undefined;
  nested: boolean;
}): JSX.Element {
  const { known: flagsRead, enabled, projects } = useProjects();
  const flagsQuery = useBootFlagsQuery();
  // An unread flag isn't "projects off": an address naming a project waits for a retry.
  const flagsFailed =
    props.project !== undefined && flagsQuery.isError && flagsQuery.data === undefined;
  const boot = useBootFlags();
  const describing = nlCompilerEnabled(boot);
  const examplesOn = examplesEnabled(boot);
  const examples = useExamples(examplesOn);
  const exampleIds = new Set((examples.data?.examples ?? []).map((e) => e.workflow_id));
  const role = useWorkspaceRole();
  // Loading needs workflows:write and removing workflows:publish, both editor and up.
  const managesExamples = examplesOn && (role === 'editor' || role === 'admin' || role === 'owner');
  // Without projects the address's project is ignored, so the list stays the whole workspace.
  const folder = enabled && props.project !== undefined ? props.project : undefined;
  const current = projects.data?.find((p) => p.id === folder);
  // A deleted or mistyped project would read as an empty workspace, so it says so instead.
  const missing = folder !== undefined && projects.data !== undefined && current === undefined;
  // The projects column narrows the list (and stacks above it on a phone), so the list waits for
  // the flags and, where projects are on, the projects read: nothing painted moves (D-3025).
  const placed = flagsRead && (!enabled || !projects.isPending);
  // An address naming a project waits for the flags and the tree, so it never shows every
  // workflow first or asks for a project that isn't there.
  const list = useWorkflowPages(
    folder === undefined ? undefined : { projectId: folder, nested: props.nested },
    props.project === undefined ||
      (flagsRead && !flagsFailed && (folder === undefined || current !== undefined)),
  );
  const stats = useWorkflowStats(null, true);
  // A name or id filter over the loaded rows (AUDIT workflows list, D-2274); the count says how
  // many match and that more may sit behind Load more.
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<StatusFilter>('any');
  const needle = q.trim().toLowerCase();
  const filtering = needle !== '' || status !== 'any';
  const shown = list.workflows.filter(
    (w) =>
      (status === 'any' || w.status === status) &&
      (needle === '' ||
        w.name.toLowerCase().includes(needle) ||
        w.id.toLowerCase().includes(needle)),
  );
  // A summary carries no project, so the sub-line names it only inside an open project.
  // With nested projects on, a row may sit in a child, so no project name is claimed.
  const projectOf = (): string | null => (props.nested ? null : (current?.name ?? null));
  const entering = useRowEntrance(missing ? [] : shown.map((w) => w.id));
  const byId = new Map((stats.data?.workflows ?? []).map((w) => [w.workflow_id, w]));
  // After a failed poll the old numbers stay cached, but the page no longer vouches for them.
  const known = stats.data !== undefined && !stats.isError;
  return (
    <section aria-labelledby="workflows-title" className="@container grid gap-3">
      <PageHeader
        titleId="workflows-title"
        title="Workflows"
        eyebrow={
          list.isSuccess
            ? `${current === undefined ? '' : `Project · ${current.name} · `}${countLine(list.workflows, list.hasMore)}`
            : current === undefined
              ? 'All projects'
              : `Project · ${current.name}`
        }
        help={<ConceptHelp term="Workflow" look="ghost" />}
        actions={
          <>
            {/* Console-only: drafting from a description, restyled as a quiet button (D-3314). */}
            {describing && (
              <a href={hrefFor({ name: 'describe' })} className={buttonClass('ghost')}>
                <Sparkles {...ICON} />
                Start from plain English
              </a>
            )}
            <a href={hrefFor({ name: 'templates' })} className={buttonClass('secondary')}>
              <LayoutTemplate {...ICON} />
              From a template
            </a>
            <a href={hrefFor({ name: 'new_workflow' })} className={buttonClass('primary')}>
              <Plus {...ICON} />
              New workflow
            </a>
          </>
        }
      />
      {/* Console-only: the sample workflows keep a quiet row under the head (D-3314). */}
      {managesExamples && <ExamplesActions examples={examples.data?.examples ?? []} />}
      {flagsFailed && (
        <ErrorBanner error={flagsQuery.error} onRetry={() => void flagsQuery.refetch()} />
      )}
      {projects.isError && (
        <ErrorBanner error={projects.error} onRetry={() => void projects.refetch()} />
      )}
      {missing && (
        <p>
          This project isn’t in this workspace. It may have been deleted.{' '}
          <a href={folderHref(undefined)}>Show all workflows</a>.
        </p>
      )}
      {/* From 64rem of page the projects stand in a column beside the list, as the preview's tree. */}
      <div
        className={`grid gap-4 ${
          placed && !missing && projects.data !== undefined
            ? '@5xl:grid-cols-[13rem_minmax(0,1fr)] @5xl:items-start @5xl:gap-6'
            : ''
        }`}
      >
        {placed && !missing && projects.data !== undefined && (
          <aside aria-labelledby="projects-rail-title" className="grid content-start gap-2">
            <p
              id="projects-rail-title"
              className="m-0 px-2 label-caps text-fg-muted max-@5xl:sr-only"
            >
              Projects
            </p>
            <ProjectTree
              projects={projects.data}
              current={current}
              nested={props.nested}
              count={
                list.isSuccess ? `${String(list.workflows.length)}${list.hasMore ? '+' : ''}` : null
              }
            />
          </aside>
        )}
        {/* A new column once placed: the skeleton's column leaves rather than moving aside. */}
        <div key={placed ? 'placed' : 'waiting'} className="grid min-w-0 content-start gap-3">
          {(list.isPending || !placed) && !missing && !projects.isError && !flagsFailed && (
            <TableSkeleton columns={WORKFLOW_COLUMNS} />
          )}
          {list.error !== null && <ErrorBanner error={list.error} />}
          {placed &&
            list.isSuccess &&
            list.workflows.length === 0 &&
            (folder === undefined ? (
              <TeachingEmptyState copy={EMPTY_STATES.workflows} />
            ) : (
              <p>
                {props.nested
                  ? 'No workflows in this project or its nested projects.'
                  : 'No workflows in this project.'}
              </p>
            ))}
          {/* Mounted from the start, so a screen reader announces the text when it appears. */}
          <p role="status" className="m-0 text-sm text-fg-muted empty:hidden">
            {stats.isError
              ? 'The 24-hour stats couldn’t load, so those columns are blank. The list still works.'
              : null}
          </p>
          {placed && !missing && list.workflows.length > 0 ? (
            <Panel
              titleId="workflow-list-title"
              title="Matching workflows"
              titleHidden
              flush
              actions={
                // The preview's table toolbar: search, a status select, and the count far right.
                <div className="flex w-full flex-wrap items-center gap-2">
                  <label className="relative flex items-center">
                    <span className="sr-only">Filter by name or id</span>
                    <Search
                      {...ICON}
                      className="pointer-events-none absolute left-2 text-fg-subtle"
                    />
                    <input
                      type="search"
                      value={q}
                      placeholder="Filter by name or id"
                      className={`${TOOL} w-64 max-w-full pl-7`}
                      onChange={(e) => {
                        setQ(e.currentTarget.value);
                      }}
                    />
                  </label>
                  <label>
                    <span className="sr-only">Status</span>
                    <select
                      value={status}
                      className={TOOL}
                      onChange={(e) => {
                        const v = e.currentTarget.value;
                        if (isStatusFilter(v)) setStatus(v);
                      }}
                    >
                      {Object.entries(STATUS_FILTERS).map(([value, label]) => (
                        <option key={value} value={value}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {/* Mounted with the field, so each new count is announced as it changes. */}
                  <p
                    role="status"
                    data-match-count=""
                    className="m-0 ml-auto text-xs text-fg-muted empty:hidden"
                  >
                    {filtering
                      ? `${String(shown.length)} of ${String(list.workflows.length)} ${
                          list.hasMore ? 'loaded ' : ''
                        }workflow${list.workflows.length === 1 ? '' : 's'} match.${
                          list.hasMore ? ' Load more to search the rest.' : ''
                        }`
                      : ''}
                  </p>
                  {!filtering && (
                    <span className="ml-auto font-mono text-xs text-fg-muted tabular-nums">
                      {`${String(shown.length)}${list.hasMore ? '+' : ''} shown`}
                    </span>
                  )}
                </div>
              }
            >
              {shown.length === 0 && (
                <p className={`m-0 flex flex-wrap items-center gap-2 ${PANEL_PAD}`}>
                  No workflow{list.hasMore ? ' loaded so far' : ''} matches
                  {needle === '' ? '' : ` “${q.trim()}”`}
                  {status === 'any' ? '' : ` with status ${STATUS_FILTERS[status].toLowerCase()}`}.
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setQ('');
                      setStatus('any');
                    }}
                  >
                    Clear the filter
                  </Button>
                </p>
              )}
              {shown.length > 0 && (
                <table role="table" className="w-full max-md:block max-md:p-2">
                  <caption className="visually-hidden">
                    Workflows, newest first, with runs created in the last 24 hours
                  </caption>
                  <thead role="rowgroup" className="max-md:sr-only">
                    <tr role="row">
                      {WORKFLOW_COLUMNS.map((c, i) => (
                        <th
                          key={c}
                          role="columnheader"
                          scope="col"
                          className={i === 3 || i === 4 ? 'text-right' : undefined}
                        >
                          {c}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody role="rowgroup" className="max-md:grid max-md:gap-2">
                    {shown.map((w) => (
                      <tr
                        role="row"
                        key={w.id}
                        className={`max-md:block max-md:rounded-control max-md:border max-md:border-border max-md:p-2 ${entering.has(w.id) ? 'row-enter' : ''}`}
                      >
                        <td role="cell" data-label="Workflow" className={CELL}>
                          <span className="flex items-center gap-2.5">
                            <span
                              aria-hidden="true"
                              className="inline-grid size-7 shrink-0 place-items-center rounded-control bg-subtle text-fg-muted max-md:hidden"
                            >
                              <Workflow {...ICON} />
                            </span>
                            <span className="grid min-w-0">
                              <span className="flex flex-wrap items-baseline gap-2">
                                <a
                                  href={hrefFor({ name: 'workflow', workflowId: w.id })}
                                  className="font-semibold text-fg no-underline hover:underline"
                                >
                                  {w.name}
                                </a>
                                {exampleIds.has(w.id) && (
                                  <span className="rounded-control border border-border px-1 text-xs text-fg-muted">
                                    Example
                                  </span>
                                )}
                              </span>
                              {/* The preview's sub-line: id, then how it starts and its project. */}
                              <span className="text-xs text-fg-muted">
                                <span className="font-mono">{w.id}</span>
                                <span className="font-mono">
                                  {[w.trigger_type, projectOf()]
                                    .filter((x) => x !== null)
                                    .map((x) => ` · ${x}`)
                                    .join('')}
                                </span>
                              </span>
                            </span>
                          </span>
                        </td>
                        <td role="cell" data-label="Status" className={CELL}>
                          <StatusChip status={w.status} labelled />
                        </td>
                        <StatCells
                          workflowId={w.id}
                          row={byId.get(w.id)}
                          known={known}
                          now={stats.dataUpdatedAt}
                        />
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {(list.loadMoreError !== null || list.hasMore) && (
                <div className={`grid gap-3 border-t border-border ${PANEL_PAD}`}>
                  {list.loadMoreError !== null && <ErrorBanner error={list.loadMoreError} />}
                  {list.hasMore && (
                    <Button
                      variant="secondary"
                      className="justify-self-start"
                      onClick={list.loadMore}
                      disabled={list.loadingMore}
                    >
                      {list.loadingMore ? 'Loading more...' : 'Load more'}
                    </Button>
                  )}
                </div>
              )}
            </Panel>
          ) : null}
        </div>
      </div>
    </section>
  );
}
