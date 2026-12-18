import { useEffect, useRef, useState, type JSX } from 'react';
import type { Approval } from '@relay/contract';
import {
  APPROVAL_DECISION_FILTERS,
  approvalFilterSearch,
  approvalListStatus,
  type ApprovalFilter,
  type ApprovalTab,
} from '../app/approval-filter.js';
import { stringifySearch } from '../app/search.js';
import { useView } from '../app/view.js';
import { plainStepName } from '../components/plain-names.js';
import { ApprovalDetail } from '../components/approval-detail.js';
import { Button } from '../components/button.js';
import { DecisionDialog, type DecisionRequest } from '../components/decision-dialog.js';
import { EmptyState } from '../components/empty-state.js';
import { ConceptHelp } from '../components/concept-help.js';
import { TeachingEmptyState } from '../components/teaching-empty-state.js';
import { EMPTY_STATES } from '../copy/copy.js';
import { ErrorBanner } from '../components/error-banner.js';
import { FacetGroup } from '../components/facet-group.js';
import { Loading } from '../components/loading.js';
import { RelativeTime } from '../components/relative-time.js';
import { StatusChip } from '../components/status-chip.js';
import { useApproval, useApprovalInbox, useInboxDecision } from '../hooks/use-approval-inbox.js';
import type { DecisionOutcome } from '../hooks/use-approvals.js';
import type { Decision } from '../api/endpoints.js';
import { outcomeText } from './approvals-page.js';
import { PageHeader } from '../components/page-header.js';
import { DueChip } from '../components/approval-sla.js';
import { useApprovalSla, type GateSla } from '../hooks/use-approval-sla.js';
import { CircleCheck, CircleX, Hand, ICON } from '../components/icons.js';
import { animate } from '../motion/animate.js';

export const pageHref = (filter: ApprovalFilter): string =>
  `#/approvals${stringifySearch({ ...approvalFilterSearch(filter) })}`;

// The preview's underline tabs and hairline rows (D-2460); the open row gets an accent edge.
const TAB =
  'inline-flex items-center gap-1.5 border-b-2 border-transparent pt-3 pb-2.5 text-sm font-medium ' +
  'no-underline text-fg-muted hover:text-fg aria-[current=page]:border-accent aria-[current=page]:text-fg';
// One shrinkable column: a grid item's automatic minimum would let a long run id widen the row.
const ROW =
  'grid grid-cols-[minmax(0,1fr)] gap-1.5 border-l-2 border-transparent py-3.5 pr-4 pl-3.5 no-underline text-fg hover:bg-bg ' +
  'aria-[current=true]:border-accent aria-[current=true]:bg-subtle';
const PAD = 'px-4 py-3';

const TAB_LABEL: Readonly<Record<ApprovalTab, string>> = {
  pending: 'Waiting',
  decided: 'Decided',
};

/** The approval after the one leaving the list, else the one before it, else none. */
export function nextAfter(rows: readonly Approval[], leaving: string): Approval | null {
  const index = rows.findIndex((a) => a.id === leaving);
  if (index === -1) return rows.find((a) => a.id !== leaving) ?? null;
  return rows[index + 1] ?? rows[index - 1] ?? null;
}

function dueOf(sla: GateSla | null, id: string): { at: string; now: number } | null {
  const at = sla?.gates.get(id)?.due_at ?? null;
  return sla === null || at === null ? null : { at, now: sla.at };
}

function ApprovalRow(props: {
  approval: Approval;
  href: string;
  selected: boolean;
  now: number;
  /** The gate's first deadline, when its policy sets one (REQ-489), and the clock to read it by. */
  due: { at: string; now: number } | null;
}): JSX.Element {
  const { approval, now } = props;
  const simple = useView() === 'simple';
  return (
    <li>
      <a
        href={props.href}
        className={ROW}
        aria-current={props.selected ? 'true' : undefined}
        data-approval-link={approval.id}
      >
        <span className="flex flex-wrap items-center gap-2 text-xs text-fg-subtle">
          <span
            aria-hidden="true"
            className="inline-flex size-5 items-center justify-center rounded-control bg-cat-approval-bg text-cat-approval-fg"
          >
            <Hand {...ICON} size={12} />
          </span>
          <span className="min-w-0 truncate font-mono">{approval.workflow_id}</span>
          <span className="ml-auto">
            {approval.status === 'pending' && props.due !== null ? (
              <DueChip dueAt={props.due.at} now={props.due.now} />
            ) : approval.status === 'pending' ? (
              <span className="rounded-control bg-subtle px-1.5 font-mono leading-5 text-fg-muted">
                <RelativeTime value={approval.created_at} now={now} />
              </span>
            ) : (
              <StatusChip status={approval.status} labelled />
            )}
          </span>
        </span>
        <span className="line-clamp-2 leading-snug font-medium break-words">
          {approval.message}
        </span>
        {simple ? (
          <span className="text-xs text-fg-subtle">{plainStepName(approval.node_id)}</span>
        ) : (
          <span className="flex flex-wrap items-center gap-x-2 font-mono text-xs text-fg-subtle">
            <span>{approval.node_id}</span>
            <span aria-hidden="true">·</span>
            <span className="min-w-0 truncate">{approval.run_id}</span>
          </span>
        )}
      </a>
    </li>
  );
}

/** The Decided tab's detail pane before anything is open; Pending opens its oldest instead. */
function PickPrompt(): JSX.Element {
  return (
    <div
      data-approval-prompt=""
      className="grid min-h-48 content-center justify-items-start gap-3 p-6 max-md:min-h-0 max-md:p-4"
    >
      <p className="m-0 text-sm text-fg-muted">Pick an approval to see its message and context.</p>
    </div>
  );
}

const NONE_SENT: ReadonlySet<string> = new Set();

/** A confirm request, with the approval to open once it's sent. */
interface InboxRequest extends DecisionRequest {
  next: Approval | null;
}

/** The list and detail panes for one tab and facet, remounted when either changes. */
function InboxPanes(props: {
  filter: ApprovalFilter;
  onChange: (filter: ApprovalFilter) => void;
  /** Approvals sent and not yet answered, or decided here: kept out of the list. */
  sending: ReadonlySet<string>;
  onDecide: (request: InboxRequest) => void;
  /** The approval opened by the last decision, which slides in once. */
  enterId: string | null;
  /** How many wait on Pending, for the page head; null until the list is in. */
  onCount: (label: string | null) => void;
}): JSX.Element {
  const { filter, onChange } = props;
  // Only a pending row leaves its list once sent; a decided one belongs on Decided.
  const sending = filter.tab === 'pending' ? props.sending : NONE_SENT;
  const inbox = useApprovalInbox(approvalListStatus(filter));
  const sla = useApprovalSla();
  const rows = inbox.approvals.filter((a) => !sending.has(a.id));
  // Pending opens the oldest by itself, as the app preview does; a link or a click still picks.
  // The pick is held, so a poll that drops it shows it as decided instead of swapping in another.
  const [autoId, setAutoId] = useState<string | null>(null);
  const first = rows[0]?.id ?? null;
  const autoFree = autoId === null || sending.has(autoId);
  if (filter.tab === 'pending' && filter.approval === null && autoFree && first !== null) {
    setAutoId(first);
  } else if (filter.approval !== null && autoId !== null) {
    // A pick replaces it; coming back to nothing picked opens the oldest again.
    setAutoId(null);
  }
  const target =
    filter.approval ??
    (filter.tab === 'pending' && autoId !== null && !sending.has(autoId) ? autoId : null);
  const listed = target === null ? null : rows.find((a) => a.id === target);
  // A link can name an approval this list doesn't hold; read it on its own once the list is in.
  // Never one being sent: the page is already moving on from it.
  const lookup = useApproval(
    target !== null && inbox.isSuccess && listed === undefined && !sending.has(target)
      ? target
      : null,
  );
  // While a poll's removal waits for the lookup, keep showing what was there, so the pane
  // neither flickers nor takes focus again.
  const [kept, setKept] = useState<Approval | null>(null);
  const fresh = listed ?? lookup.data ?? null;
  if (fresh !== null && fresh !== kept) setKept(fresh);
  const selected = fresh ?? (kept !== null && kept.id === target ? kept : null);

  // After a decision the next approval slides in, once; opening or switching rows stays still.
  const enter = useRef<HTMLDivElement>(null);
  const entered = useRef<string | null>(null);
  const selectedId = selected?.id ?? null;
  const { enterId } = props;
  useEffect(() => {
    if (enterId === null || selectedId !== enterId || entered.current === enterId) return;
    entered.current = enterId;
    if (enter.current === null) return;
    const motion = animate(
      enter.current,
      { opacity: [0, 1], transform: ['translateX(12px)', 'translateX(0)'] },
      { speed: 'base' },
    );
    return () => {
      motion.stop();
    };
  }, [enterId, selectedId]);

  const caption =
    filter.tab === 'pending'
      ? 'Pending approvals, oldest first'
      : 'Decided approvals, newest first';
  const count = filter.tab === 'pending' && inbox.isSuccess ? rows.length : null;
  const countLabel = count === null ? null : `${String(count)}${inbox.hasMore ? '+' : ''}`;
  const { onCount } = props;
  useEffect(() => {
    onCount(countLabel);
  }, [onCount, countLabel]);
  return (
    <div
      data-approval-inbox=""
      className="grid min-h-[40rem] grid-cols-[minmax(0,1fr)] rounded-control border border-border bg-surface max-md:min-h-0 md:grid-cols-[minmax(18rem,23rem)_minmax(0,1fr)]"
    >
      <div className="flex min-w-0 flex-col border-border max-md:border-b md:border-r">
        <nav aria-label="Approval lists" className="flex gap-5 border-b border-border px-4">
          {(['pending', 'decided'] as const).map((tab) => (
            <a
              key={tab}
              className={TAB}
              href={pageHref({ tab, decision: null, approval: null })}
              aria-current={filter.tab === tab ? 'page' : undefined}
            >
              {TAB_LABEL[tab]}
              {tab === 'pending' && count !== null && (
                // For the eye: the list below says how many rows it holds.
                <span
                  data-count=""
                  aria-hidden="true"
                  className="rounded-control bg-status-waiting-approval-bg px-1 font-mono text-xs leading-4 text-status-waiting-approval-fg"
                >
                  {count}
                  {inbox.hasMore ? '+' : ''}
                </span>
              )}
            </a>
          ))}
        </nav>
        {filter.tab === 'decided' && (
          <div className={PAD}>
            <FacetGroup
              legend="Decision"
              single
              anyLabel="Any decision"
              options={APPROVAL_DECISION_FILTERS.map((v) => ({ value: v, label: v }))}
              selected={filter.decision === null ? [] : [filter.decision]}
              onChange={([decision]) => {
                onChange({ ...filter, decision: decision ?? null, approval: null });
              }}
            />
          </div>
        )}
        {inbox.isPending && (
          <div className={PAD}>
            <Loading />
          </div>
        )}
        {inbox.error !== null && (
          <div className={PAD}>
            <ErrorBanner error={inbox.error} />
          </div>
        )}
        {inbox.isSuccess && rows.length === 0 && !inbox.hasMore && filter.decision === null && (
          <div className={PAD}>
            <TeachingEmptyState
              copy={
                filter.tab === 'pending'
                  ? EMPTY_STATES.pendingApprovals
                  : EMPTY_STATES.decidedApprovals
              }
            />
          </div>
        )}
        {inbox.isSuccess && rows.length === 0 && !inbox.hasMore && filter.decision !== null && (
          <div className={PAD}>
            <EmptyState
              title="No matching approvals"
              action={
                <Button
                  variant="secondary"
                  onClick={() => {
                    onChange({ ...filter, decision: null, approval: null });
                  }}
                >
                  Show every decision
                </Button>
              }
            >
              No decided approval is {filter.decision}.
            </EmptyState>
          </div>
        )}
        {inbox.isSuccess && rows.length === 0 && inbox.hasMore && (
          <p className={`m-0 text-sm text-fg-muted ${PAD}`}>
            Nothing to show on this page yet. Load more to keep looking.
          </p>
        )}
        {rows.length > 0 && (
          <ul
            aria-label={caption}
            className="m-0 list-none divide-y divide-border border-b border-border p-0"
          >
            {rows.map((a) => (
              <ApprovalRow
                key={a.id}
                approval={a}
                href={pageHref({ ...filter, approval: a.id })}
                selected={a.id === target}
                now={inbox.updatedAt}
                due={dueOf(sla, a.id)}
              />
            ))}
          </ul>
        )}
        {inbox.loadMoreError !== null && (
          <div className={PAD}>
            <ErrorBanner error={inbox.loadMoreError} />
          </div>
        )}
        {inbox.hasMore && (
          <div className={PAD}>
            <Button variant="secondary" onClick={inbox.loadMore} disabled={inbox.loadingMore}>
              {inbox.loadingMore ? 'Loading more...' : 'Load more'}
            </Button>
          </div>
        )}
      </div>
      <div ref={enter} data-approval-enter="" className="min-w-0">
        {selected !== null ? (
          <ApprovalDetail
            approval={selected}
            now={inbox.updatedAt}
            closeHref={filter.tab === 'pending' ? null : pageHref({ ...filter, approval: null })}
            takeFocus={filter.approval !== null}
            onDecide={(decision) => {
              // The row to open next is the one beside it now, before it leaves the list.
              props.onDecide({ approval: selected, decision, next: nextAfter(rows, selected.id) });
            }}
          />
        ) : target !== null && lookup.isError ? (
          <div className="p-6 max-md:p-4">
            <ErrorBanner error={lookup.error} />
          </div>
        ) : target !== null && lookup.isFetching ? (
          <div className="p-6 max-md:p-4">
            <Loading />
          </div>
        ) : (
          rows.length > 0 && <PickPrompt />
        )}
      </div>
    </div>
  );
}

/**
 * The approvals inbox for a signed-in session (REQ-247): a list pane with Pending and Decided
 * tabs and a detail pane with the message, the run's context and the decision buttons. The tab,
 * the decision facet and the open approval live in the URL. A decision asks for a confirm with
 * an optional comment, takes the row out of the list at once and opens the next one, moving
 * focus to it. The panes are remounted per tab and facet, so each list is its own query; the
 * decision state lives here, above them, so an answer that lands after a tab switch is still
 * announced and still finds its row.
 */
export function ApprovalsInbox(props: {
  filter: ApprovalFilter;
  onChange: (filter: ApprovalFilter) => void;
}): JSX.Element {
  const { filter, onChange } = props;
  const [sending, setSending] = useState<ReadonlySet<string>>(() => new Set());
  const [confirming, setConfirming] = useState<InboxRequest | null>(null);
  const [outcome, setOutcome] = useState<DecisionOutcome | null>(null);
  const [enterId, setEnterId] = useState<string | null>(null);
  const [waiting, setWaiting] = useState<string | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusHeading = useRef(false);
  const ownDecisions = useRef(new Set<string>());

  // What the late answers of a decision need: the current URL, whether a confirm is open, and
  // whether this page is still on screen (a mutation's callbacks outlive the component).
  const latest = useRef({ filter, confirming: false, mounted: true });
  useEffect(() => {
    latest.current.filter = filter;
    latest.current.confirming = confirming !== null;
  });
  useEffect(() => {
    const state = latest.current;
    state.mounted = true;
    return () => {
      state.mounted = false;
    };
  }, []);

  const decide = useInboxDecision((o) => {
    const state = latest.current;
    if (!state.mounted) return;
    // A decided approval isn't pending any more, so it stays out; only a failure brings it back.
    if (o.kind === 'failed') {
      setSending((ids) => new Set([...ids].filter((id) => id !== o.approvalId)));
    }
    // A second request that slipped through gets our own 409; keep the first answer.
    if (o.kind === 'already_decided' && ownDecisions.current.has(o.approvalId)) return;
    if (o.kind === 'decided') ownDecisions.current.add(o.approvalId);
    setOutcome(o);
    // The row is back in the pending list: reopen it there, so its error sits beside it. Not
    // on another tab, and not behind an open confirm.
    if (o.kind === 'failed' && state.filter.tab === 'pending' && !state.confirming) {
      onChange({ ...state.filter, approval: o.approvalId });
    }
  });

  // Nothing left to open after a decision: focus goes to the page heading (REQ-041). The tick
  // reruns this when the decided approval had opened by itself, as the address doesn't change.
  const [decidedTick, setDecidedTick] = useState(0);
  useEffect(() => {
    if (focusHeading.current && filter.approval === null) {
      focusHeading.current = false;
      heading.current?.focus();
    }
  }, [filter.approval, decidedTick]);

  const confirm = (request: InboxRequest, comment: string | undefined): void => {
    setConfirming(null);
    const next = request.next;
    focusHeading.current = next === null;
    setDecidedTick((t) => t + 1);
    setEnterId(next?.id ?? null);
    setSending((ids) => new Set([...ids, request.approval.id]));
    onChange({ ...filter, approval: next?.id ?? null });
    decide.mutate({
      approvalId: request.approval.id,
      decision: request.decision,
      comment,
      contextSha256: request.approval.context_sha256,
    });
  };

  const view = useView();
  const message = outcome === null ? null : outcomeText(outcome, view);
  // Opening an approval doesn't refetch: the panes are keyed by the tab and facet only.
  const panesKey = `${filter.tab}:${filter.decision ?? ''}`;
  return (
    <section aria-labelledby="approvals-title">
      <PageHeader
        titleId="approvals-title"
        title="Approvals"
        headingRef={heading}
        eyebrow={
          filter.tab !== 'pending'
            ? 'Decided'
            : waiting === null
              ? 'Waiting on a decision'
              : `${waiting} waiting`
        }
        help={<ConceptHelp term="Approval" look="ghost" />}
      />
      <p role="status" className="m-0 mb-2 flex items-center gap-1.5 text-sm">
        {outcome?.kind === 'decided' && (
          <Stamp key={outcome.approvalId} decision={outcome.decision} />
        )}
        {message}
      </p>
      {outcome?.kind === 'failed' && <ErrorBanner error={outcome.error} />}
      <InboxPanes
        key={panesKey}
        filter={filter}
        onChange={onChange}
        sending={sending}
        onDecide={setConfirming}
        enterId={enterId}
        onCount={setWaiting}
      />
      <DecisionDialog
        request={confirming}
        onCancel={() => {
          setConfirming(null);
        }}
        onConfirm={confirm}
      />
    </section>
  );
}

/** The mark a decision leaves: it lands with a quick scale, or simply shows when motion is cut. */
function Stamp(props: { decision: Decision }): JSX.Element {
  const mark = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (mark.current === null) return;
    const motion = animate(
      mark.current,
      { opacity: [0, 1], transform: ['scale(1.6)', 'scale(1)'] },
      { speed: 'fast' },
    );
    return () => {
      motion.stop();
    };
  }, []);
  const Icon = props.decision === 'reject' ? CircleX : CircleCheck;
  return (
    <span
      ref={mark}
      data-stamp=""
      aria-hidden="true"
      className={`inline-flex shrink-0 ${props.decision === 'reject' ? 'text-danger-text' : 'text-success-text'}`}
    >
      <Icon {...ICON} />
    </span>
  );
}
