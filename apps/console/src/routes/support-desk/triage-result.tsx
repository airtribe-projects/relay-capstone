import { useId, type JSX } from 'react';
import { hrefFor } from '../../app/router.js';
import { Badge } from '../../components/badge.js';
import { Button, dangerOutlineClass } from '../../components/button.js';
import { Callout } from '../../components/callout.js';
import { ErrorBanner } from '../../components/error-banner.js';
import { Check, CircleCheck, CircleX, ICON, TriangleAlert, X } from '../../components/icons.js';
import { Loading } from '../../components/loading.js';
import { Panel } from '../../components/panel.js';
import { StatusChip } from '../../components/status-chip.js';
import { resultOf } from './data.js';
import { useReplyDecision, useTriageRun } from './use-support-desk.js';

// The approvals pane's decide bar, at the panel's size (D-3318).
const DECIDE = 'h-8';

function ReplyDecision(props: { id: string; runId: string; refundReview: boolean }): JSX.Element {
  const { approval, decision, deciding, submit } = useReplyDecision(props.id, props.runId);
  if (approval.isPending) return <Loading />;
  if (approval.isError)
    return <ErrorBanner error={approval.error} onRetry={() => void approval.refetch()} />;
  const status = decision.data?.status ?? approval.data.status;
  return (
    <section
      aria-label="Reply decision"
      className="-mx-4 -mb-4 grid gap-2 border-t border-border bg-bg px-4 py-3"
    >
      {status === 'pending' ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="success"
            className={DECIDE}
            disabled={deciding}
            onClick={() => {
              submit('approve');
            }}
          >
            <Check {...ICON} />
            Approve
          </Button>
          <button
            type="button"
            className={dangerOutlineClass(DECIDE)}
            disabled={deciding}
            onClick={() => {
              submit('reject');
            }}
          >
            <X {...ICON} />
            Reject
          </button>
          <span className="ml-auto text-xs text-fg-subtle max-md:ml-0 max-md:basis-full">
            {props.refundReview
              ? "Approving also starts a refund review for the ticket's order."
              : 'One decision only. Approving sends the reply.'}
          </span>
        </div>
      ) : (
        <p role="status" className="m-0 text-sm">
          Reply {status}.
        </p>
      )}
      {decision.isError && <ErrorBanner error={decision.error} />}
    </section>
  );
}

const ESCALATIONS: Readonly<Record<string, string>> = {
  model_escalated: 'Triage requested a human review.',
  low_confidence: 'Triage confidence was too low.',
  check_failed: 'The draft failed its checks.',
  guard_flagged: 'The guard check flagged this ticket before a draft was written.',
};

/** The triage run's outcome as the preview's draft card: the reply, its sources, the check, the decision. */
export function TriageResult({
  runId,
  ticketId,
}: {
  runId: string;
  ticketId: string;
}): JSX.Element {
  const titleId = useId();
  const query = useTriageRun(runId);
  if (query.isPending) return <Loading />;
  if (query.isError)
    return <ErrorBanner error={query.error} onRetry={() => void query.refetch()} />;
  const run = query.data;
  const { draft, check, escalation, approvalId, refundReview } = resultOf(run);
  const citations = draft === undefined ? [] : [...new Set(draft.citations)];
  return (
    <Panel
      titleId={titleId}
      title={draft === undefined ? `Triage · ${ticketId}` : `Draft reply · ${ticketId}`}
      actions={
        <>
          {citations.length > 0 && (
            <Badge tone="info" look="soft">
              cited
            </Badge>
          )}
          <span role="status" aria-atomic="true" className="inline-flex items-center">
            <span className="sr-only">Run status: </span>
            <StatusChip status={run.status} labelled mark="dot" />
          </span>
          <a className="text-xs" href={hrefFor({ name: 'run', runId })}>
            View run
          </a>
        </>
      }
    >
      {escalation !== undefined && (
        <Callout label="Escalation" tone="warning" icon={TriangleAlert}>
          <span>Escalated. {ESCALATIONS[escalation]}</span>
        </Callout>
      )}
      {draft !== undefined && (
        <>
          <p className="m-0 whitespace-pre-wrap break-words">
            {draft.reply}
            {citations.length > 0 && (
              <sup className="ml-0.5 font-mono whitespace-nowrap text-link">
                {citations.map((_, index) => `[${String(index + 1)}]`).join('')}
              </sup>
            )}
          </p>
          <div className="grid gap-1 border-t border-border pt-2 text-sm text-fg-subtle">
            <h3 className="sr-only">Citations</h3>
            {citations.length === 0 ? (
              <p className="m-0">No citations.</p>
            ) : (
              <ol className="m-0 grid list-none gap-1 p-0">
                {citations.map((citation, index) => (
                  <li key={citation}>
                    <span className="font-mono">[{index + 1}]</span>{' '}
                    <span className="font-mono text-xs">{citation}</span>
                  </li>
                ))}
              </ol>
            )}
          </div>
        </>
      )}
      {check !== undefined && (
        <Callout
          label="Draft check"
          tone={check.pass ? 'ok' : 'danger'}
          icon={check.pass ? CircleCheck : CircleX}
        >
          <span>{check.pass ? 'Draft check passed.' : 'Draft check failed.'}</span>
          {check.issues.length > 0 && (
            <ul className="m-0 grid gap-0.5 pl-4">
              {check.issues.map((issue, index) => (
                <li key={index}>
                  {issue.code.replaceAll('_', ' ')}: {issue.detail}
                </li>
              ))}
            </ul>
          )}
        </Callout>
      )}
      {approvalId != null && check?.pass === true && draft !== undefined && (
        <ReplyDecision key={approvalId} id={approvalId} runId={runId} refundReview={refundReview} />
      )}
    </Panel>
  );
}
