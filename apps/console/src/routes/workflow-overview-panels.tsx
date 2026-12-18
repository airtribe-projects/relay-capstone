import type { JSX } from 'react';
import type { Workflow, WorkflowDefinition } from '@relay/contract';
import { hrefFor } from '../app/router.js';
import { curlExample } from '../app/curl-example.js';
import { CopyButton } from '../components/copy-button.js';
import { EmptyState } from '../components/empty-state.js';
import { ErrorBanner } from '../components/error-banner.js';
import { Loading } from '../components/loading.js';
import { ChevronRight, ICON } from '../components/icons.js';
import { Panel, PANEL_PAD } from '../components/panel.js';
import { RelativeTime } from '../components/relative-time.js';
import { StatusChip } from '../components/status-chip.js';
import { formatDuration } from '../components/time.js';
import { RECENT_RUNS_LIMIT, useWorkflowRecentRuns } from '../hooks/use-overview.js';
import { useVersionDefinition } from '../hooks/use-workflow-console.js';

const RECENT_ROWS = RECENT_RUNS_LIMIT;

/** The workflow's newest runs, as the app preview's workflow overview lists them (D-2357). */
export function WorkflowRecentRuns(props: { workflowId: string }): JSX.Element {
  const recent = useWorkflowRecentRuns(props.workflowId);
  const rows = recent.data?.runs.slice(0, RECENT_ROWS) ?? [];
  return (
    <Panel
      titleId="workflow-recent-title"
      title="Recent runs"
      flush
      actions={
        // The preview's quiet "All ›" link; the name keeps saying whose runs (D-3315).
        <a
          href={hrefFor({ name: 'runs', workflowId: props.workflowId })}
          className="inline-flex items-center gap-1 text-xs text-fg-muted no-underline hover:text-fg"
        >
          All runs
          <span className="sr-only"> of this workflow</span>
          <ChevronRight {...ICON} />
        </a>
      }
    >
      {recent.isPending && (
        <div className={PANEL_PAD}>
          <Loading />
        </div>
      )}
      {recent.error !== null && (
        <div className={PANEL_PAD}>
          <ErrorBanner error={recent.error} />
          {rows.length > 0 && (
            <p className="m-0 mt-2 text-sm text-fg-muted">
              The list below is from the last read that worked.
            </p>
          )}
        </div>
      )}
      {recent.isSuccess && rows.length === 0 && (
        <div className={PANEL_PAD}>
          <EmptyState title="No runs yet">
            Start one from the trigger beside this list, or from the builder&apos;s test run.
          </EmptyState>
        </div>
      )}
      {rows.length > 0 && (
        // A named scroll region, so a narrow screen scrolls the table, not the page (WCAG 1.4.10).
        <div role="region" aria-label="Recent runs table" tabIndex={0} className="table-scroll">
          <table className="w-full">
            <caption className="sr-only">The newest runs of this workflow</caption>
            <thead>
              <tr>
                <th scope="col">Status</th>
                <th scope="col">Run</th>
                <th scope="col">Started</th>
                <th scope="col">Duration</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((run) => (
                <tr key={run.run_id}>
                  <td>
                    <StatusChip status={run.status} labelled />
                  </td>
                  <td>
                    <a
                      href={hrefFor({ name: 'run', runId: run.run_id })}
                      className="inline-block max-w-[13ch] truncate align-bottom font-mono text-fg no-underline hover:underline"
                      title={run.run_id}
                    >
                      {run.run_id}
                    </a>
                  </td>
                  <td className="whitespace-nowrap">
                    <RelativeTime
                      value={run.started_at}
                      now={recent.dataUpdatedAt}
                      empty="not started"
                    />
                  </td>
                  <td className="font-mono whitespace-nowrap">
                    {run.duration_ms === null ? 'not finished' : formatDuration(run.duration_ms)}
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

/**
 * How runs start, as the app preview's Trigger panel shows it (D-2357): the webhook's URL and
 * header, or the trigger API call, with a request to copy. The secret never shows here; the
 * request reads it from `$RELAY_SECRET`, and the builder's trigger setup is where it is set.
 */
export function WorkflowTrigger(props: {
  workflow: Workflow;
  origin?: string;
  /** The serving version's trigger, when the draft differs from it. */
  trigger?: WorkflowDefinition['trigger'];
}): JSX.Element {
  const { workflow } = props;
  const trigger = props.trigger ?? workflow.definition.trigger;
  // The console always talks to the api on its own origin (same-origin credentials), so this is the api's origin.
  const origin = props.origin ?? window.location.origin;
  const kind = trigger.type === 'webhook' ? 'webhook' : 'manual';
  const url = `${origin}/hooks/${encodeURIComponent(workflow.id)}`;
  // An empty input: the workflow's own fields go in where the example leaves `{}`.
  const example = curlExample({ origin, workflowId: workflow.id, kind, input: {}, secret: null });
  const signedBy =
    trigger.type === 'webhook' && trigger.signing_secret !== undefined
      ? (trigger.signature_scheme ?? 'standard_webhooks')
      : null;
  const failure = trigger.type === 'on_failure';
  // A signed hook also needs its signature headers, and the api refuses a manual on_failure start.
  const offerExample = signedBy === null && !failure;
  return (
    <Panel
      titleId="workflow-trigger-title"
      title="Trigger"
      actions={
        <span className="rounded-control bg-subtle px-1.5 py-px font-mono text-xs text-fg-muted">
          {trigger.type}
        </span>
      }
    >
      <div className="grid gap-3 text-sm">
        {trigger.type === 'webhook' && (
          <>
            <div className="grid gap-1">
              <span className="font-medium">Webhook URL</span>
              <span className="flex min-w-0 items-center gap-2">
                <code className="min-w-0 truncate rounded-control border bg-bg px-2 py-1 font-mono text-xs">
                  {url}
                </code>
                <CopyButton value={url} label="webhook URL" />
              </span>
            </div>
            {signedBy === null ? (
              <p className="m-0">
                Send the secret in the <code className="font-mono">X-Relay-Secret</code> header.
              </p>
            ) : signedBy === 'standard_webhooks' ? (
              <p className="m-0">
                Send the secret in the <code className="font-mono">X-Relay-Secret</code> header, and
                sign each request with Standard Webhooks headers using the secret named “
                {trigger.signing_secret}”.
              </p>
            ) : (
              <p className="m-0">
                Signed by {signedBy} with the secret named “{trigger.signing_secret}”, so callers
                send no X-Relay-Secret.
              </p>
            )}
          </>
        )}
        {failure && (
          <p className="m-0">
            Starts when a workflow that names it in <code className="font-mono">on_failure</code>{' '}
            has a failed run. It can&apos;t be started by hand or from the API.
          </p>
        )}
        {trigger.type === 'schedule' && (
          <p className="m-0">
            Runs on the schedule <code className="font-mono">{trigger.cron ?? ''}</code>
            {trigger.timezone === undefined ? '' : ` (${trigger.timezone})`}. It can also start from
            the API:
          </p>
        )}
        {trigger.type !== 'webhook' && trigger.type !== 'schedule' && !failure && (
          <p className="m-0">Starts from the console&apos;s Run now or the API:</p>
        )}
        {trigger.type !== 'webhook' && !failure && (
          <p className="m-0 text-fg-muted">
            The run&apos;s input goes in <code className="font-mono">input</code>; the API key comes
            from Settings.
          </p>
        )}
        {offerExample && (
          <div className="grid gap-1">
            <span className="flex items-center justify-between gap-2">
              <span className="font-medium">Example request</span>
              <CopyButton value={example} label="example request" />
            </span>
            <pre className="m-0 overflow-x-auto rounded-control border bg-bg p-3 font-mono text-xs">
              {example}
            </pre>
          </div>
        )}
      </div>
    </Panel>
  );
}

/**
 * Trigger for the version that actually serves: a live-edited draft can change the trigger
 * type, and the API starts runs from the published definition, so the draft's would mislead.
 */
export function ServingTrigger(props: {
  workflow: Workflow;
  /** The published version when the draft differs from it; null when the draft is what serves. */
  servingVersion: number | null;
}): JSX.Element {
  const serving = useVersionDefinition(props.workflow.id, props.servingVersion);
  if (props.servingVersion === null) return <WorkflowTrigger workflow={props.workflow} />;
  if (serving.data !== undefined) {
    return <WorkflowTrigger workflow={props.workflow} trigger={serving.data.trigger} />;
  }
  return (
    <Panel titleId="workflow-trigger-title" title="Trigger">
      {serving.isError ? (
        <ErrorBanner error={serving.error} onRetry={() => void serving.refetch()} />
      ) : (
        <Loading />
      )}
    </Panel>
  );
}
