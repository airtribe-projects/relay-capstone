import type { JSX } from 'react';
import type { FailureGroup } from '@relay/contract';
import { hrefFor } from '../app/router.js';
import { TIME_RANGES, type TimeRange } from '../app/run-filter.js';
import { useWorkspaceRole } from '../app/use-signed-in.js';
import { useView } from '../app/view.js';
import { RUN_ERRORS } from '../copy/errors.js';
import { useFailureGroups } from '../hooks/use-failure-groups.js';
import { useWorkflows } from '../hooks/use-workflows.js';
import { useRecoveryAction } from '../hooks/use-profile.js';
import { buttonClass } from './button.js';
import { ErrorBanner } from './error-banner.js';
import { Panel } from './panel.js';
import { RelativeTime } from './relative-time.js';
import { Skeleton } from './skeleton.js';
import { plural } from '../app/format.js';

/** The api lists at most this many workflows per group (REQ-238). */
const WORKFLOW_CAP = 10;

/**
 * A group's title: the known error's plain title, or the code itself when Relay has no wording
 * for it, so two unknown codes never read the same in either view.
 */
function groupTitle(code: string | null): { text: string; code: boolean } {
  if (code === null) return { text: 'No error code recorded', code: false };
  const known = Object.hasOwn(RUN_ERRORS, code) ? RUN_ERRORS[code] : undefined;
  return known === undefined ? { text: code, code: true } : { text: known.title, code: false };
}

/** The preview's alert column, as Relay has no alert per error: who took the failures over. */
function routedText(g: FailureGroup, simple: boolean): string {
  const dead = g.runs - g.routed;
  if (simple) return g.routed === 0 ? 'None' : `Ran for ${plural(g.routed, 'run')}`;
  return g.routed === 0
    ? plural(dead, 'dead letter')
    : `${plural(g.routed, 'handled run')}, ${plural(dead, 'dead letter')}`;
}

/** Workflow names for the ids a group lists; an id stands in until the list loads or if it fails. */
function useWorkflowNames(): (id: string) => string {
  const q = useWorkflows();
  const byId = new Map((q.data ?? []).map((w) => [w.id, w.name]));
  return (id) => byId.get(id) ?? id;
}

function Row(props: {
  group: FailureGroup;
  now: number;
  canRecover: boolean;
  simple: boolean;
  name: (id: string) => string;
}): JSX.Element {
  const { group: g, now, canRecover, simple } = props;
  const title = groupTitle(g.error_code);
  const newest = g.recent_run_ids[0];
  const more = g.workflow_ids.length >= WORKFLOW_CAP;
  return (
    <tr className="align-top">
      <th scope="row" className="min-w-40 font-normal">
        {!simple && !title.code && g.error_code !== null && (
          <>
            <code className="block font-mono text-xs text-danger-text">{g.error_code}</code>{' '}
          </>
        )}
        <span className={title.code ? 'font-mono text-xs text-danger-text' : undefined}>
          {title.text}
        </span>
      </th>
      <td className="max-md:hidden">
        {g.workflow_ids.map((id, i) => (
          <span key={id}>
            {i > 0 && ', '}
            <a
              className="font-normal no-underline hover:underline"
              href={hrefFor({ name: 'workflow', workflowId: id })}
            >
              {props.name(id)}
            </a>
          </span>
        ))}
        {more && (
          <span className="text-fg-muted">
            {' '}
            (the first {String(WORKFLOW_CAP)}; there may be more)
          </span>
        )}
      </td>
      <td className="text-right font-mono tabular-nums">{g.runs}</td>
      <td className="whitespace-nowrap text-fg-muted max-md:hidden">
        <RelativeTime value={g.last_failed_at} now={now} />
      </td>
      <td className="max-md:hidden">{routedText(g, simple)}</td>
      <td className="text-right whitespace-nowrap">
        {newest !== undefined && (
          <a
            className={buttonClass(
              canRecover ? 'secondary' : 'ghost',
              'min-h-7 px-2 text-xs no-underline',
            )}
            href={hrefFor({ name: 'run', runId: newest })}
            data-recover-newest={canRecover ? '' : undefined}
          >
            {canRecover ? 'Recover' : 'Open'}{' '}
            <span className="visually-hidden">{`the newest run, ${title.text}`}</span>
          </a>
        )}
      </td>
    </tr>
  );
}

/** The most groups `GET /stats/failures` returns (`FailureStats.groups`, REQ-238). */
const MAX_FAILURE_GROUPS = 100;

/** Approvers and viewers can't recover a run; the api still decides for everyone else. */
function useCanRecover(): boolean {
  const role = useWorkspaceRole();
  const recovery = useRecoveryAction(true);
  return recovery && role !== 'approver' && role !== 'viewer';
}

/**
 * The runs list's failed runs grouped by error (AUDIT failures, D-2275), in the preview's
 * failures table since D-3319: one row per error code in the api's order (most runs first), with
 * its workflows by name, the run count, the newest failure, how many went to the on-failure
 * handler (where the preview has its alert switch) and the newest run one click away. Shown only
 * where the api serves `GET /stats/failures` (REQ-238), for a named range, since the api groups
 * by failure time.
 */
export function FailureGroups(props: {
  from: string;
  range: TimeRange;
  workflowId: string | null;
}): JSX.Element | null {
  const q = useFailureGroups({ from: props.from, workflowId: props.workflowId });
  const canRecover = useCanRecover();
  const simple = useView() === 'simple';
  const names = useWorkflowNames();
  const label = TIME_RANGES[props.range].label.toLowerCase();
  if (q.isPending) return <Skeleton label="Loading failed runs by error..." rows={1} />;
  if (q.isError) return <ErrorBanner error={q.error} onRetry={() => void q.refetch()} />;
  const groups = q.data.groups;
  if (groups.length === 0) return null;
  const total = groups.reduce((sum, g) => sum + g.runs, 0);
  // At the cap the api may have left groups out, so the sum covers only those shown.
  const capped = groups.length >= MAX_FAILURE_GROUPS;
  return (
    <Panel
      titleId="failure-groups-title"
      title={`Failed runs by error, ${label}`}
      flush
      actions={
        <span className="font-mono text-xs text-fg-muted" data-failure-total="">
          {capped
            ? `${plural(total, 'failed run')} in the first ${String(groups.length)} groups; more groups may exist`
            : `${plural(total, 'failed run')} in ${plural(groups.length, 'group')}`}
        </span>
      }
    >
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="whitespace-nowrap">
              <th scope="col">Error</th>
              <th scope="col" className="max-md:hidden">
                Workflows
              </th>
              <th scope="col" className="text-right">
                Runs
              </th>
              <th scope="col" className="max-md:hidden">
                Last seen
              </th>
              <th scope="col" className="max-md:hidden">
                {simple ? 'Follow-up' : 'On failure'}
              </th>
              <th scope="col">
                <span className="visually-hidden">Newest run</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <Row
                key={g.error_code ?? ''}
                group={g}
                now={q.dataUpdatedAt}
                canRecover={canRecover}
                simple={simple}
                name={names}
              />
            ))}
          </tbody>
        </table>
      </div>
      <p className="m-0 border-t border-border px-4 py-3 text-xs text-fg-muted">
        Grouped by when each run failed, so a total can differ from the list below, which goes by
        when runs were created.
        {canRecover &&
          ' Recover opens the newest run, where the recovery preview shows what would run again. Anything the run already sent is carried over, never sent twice.'}
      </p>
    </Panel>
  );
}
