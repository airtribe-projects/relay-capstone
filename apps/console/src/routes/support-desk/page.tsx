import { useId, useRef, useState, type JSX, type KeyboardEvent } from 'react';
import { Badge, type BadgeTone } from '../../components/badge.js';
import { Button } from '../../components/button.js';
import { ErrorBanner } from '../../components/error-banner.js';
import { Loading } from '../../components/loading.js';
import { PageHeader } from '../../components/page-header.js';
import { Panel, PANEL_LIST, PANEL_PAD } from '../../components/panel.js';
import { EvalPanel } from './eval-panel.js';
import { TriageResult } from './triage-result.js';
import { useTicketContext, useTickets, useTriage } from './use-support-desk.js';

// TrustDesk's own status words; anything else reads as neutral rather than guessed at.
const WAITING = new Set(['open', 'new', 'pending']);
const DONE = new Set(['solved', 'resolved', 'closed']);

function ticketTone(status: string): BadgeTone {
  if (WAITING.has(status)) return 'warn';
  return DONE.has(status) ? 'ok' : 'neutral';
}

function TicketStatus({ status }: { status: string }): JSX.Element {
  return (
    <Badge tone={ticketTone(status)} look="soft">
      {status.replaceAll('_', ' ')}
    </Badge>
  );
}

const KV = 'm-0 grid gap-x-3 gap-y-1 text-sm min-[360px]:grid-cols-[7rem_minmax(0,1fr)]';
const DT = 'text-fg-muted';

function MaskedTicket(props: {
  id: string;
  runId: string | undefined;
  start: () => void;
  starting: boolean;
  error: unknown;
}): JSX.Element {
  const titleId = useId();
  const ticket = useTicketContext(props.id);
  if (ticket.isPending) return <Loading />;
  if (ticket.isError)
    return <ErrorBanner error={ticket.error} onRetry={() => void ticket.refetch()} />;
  const { customer, order, recent_orders, history, ticket: context } = ticket.data;
  return (
    <div className="grid min-w-0 content-start gap-4">
      <Panel
        titleId={titleId}
        title={context.subject}
        actions={
          <>
            <span className="font-mono text-xs text-fg-subtle">{context.ticket_id}</span>
            <TicketStatus status={context.status} />
          </>
        }
      >
        <p className="m-0 whitespace-pre-wrap break-words">{context.body}</p>
        <dl className={KV}>
          <dt className={DT}>Customer</dt>
          <dd className="m-0 break-words">
            {customer.name} · {customer.email}
            {customer.phone ? ` · ${customer.phone}` : ''}
          </dd>
          <dt className={DT}>Linked order</dt>
          <dd className="m-0 font-mono text-xs leading-5">
            {order ? `${order.order_id} · ${order.status}` : 'No linked order'}
          </dd>
        </dl>
        {recent_orders.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer text-fg-muted">Recent orders</summary>
            <ul className="m-0 mt-1 grid gap-0.5 pl-4 font-mono text-xs">
              {recent_orders.map((row) => (
                <li key={row.order_id}>
                  {row.order_id} · {row.status}
                </li>
              ))}
            </ul>
          </details>
        )}
        {history.length > 0 && (
          <details className="text-sm">
            <summary className="cursor-pointer text-fg-muted">Ticket history</summary>
            <ul className="m-0 mt-1 grid gap-0.5 pl-4">
              {history.map((row) => (
                <li key={row.ticket_id}>
                  <span className="font-mono text-xs">{row.ticket_id}</span> · {row.subject} ·{' '}
                  {row.status}
                </li>
              ))}
            </ul>
          </details>
        )}
        {props.runId === undefined && (
          <div className="flex flex-wrap items-center gap-3 border-t border-border pt-3">
            <Button onClick={props.start} disabled={props.starting}>
              {props.starting ? 'Starting triage…' : 'Triage'}
            </Button>
            <span className="text-xs text-fg-subtle">
              Starts the triage workflow with this ticket&apos;s id only.
            </span>
          </div>
        )}
        {props.error != null && <ErrorBanner error={props.error} />}
      </Panel>
      {props.runId !== undefined && <TriageResult runId={props.runId} ticketId={props.id} />}
    </div>
  );
}

function Tickets(): JSX.Element {
  const listId = useId();
  const emptyId = useId();
  const [selected, setSelected] = useState<string | null>(null);
  const [cursors, setCursors] = useState<readonly string[]>([]);
  const cursor = cursors.at(-1);
  const { triages, starting, triage, start } = useTriage();
  const tickets = useTickets(cursor);
  const next = tickets.data?.next_after;
  return (
    <div className="grid items-start gap-4 md:grid-cols-[minmax(14rem,1fr)_minmax(0,1.6fr)]">
      <Panel titleId={listId} title="Tickets" flush>
        {tickets.isPending && <Loading />}
        {tickets.isError && (
          <div className={PANEL_PAD}>
            <ErrorBanner error={tickets.error} onRetry={() => void tickets.refetch()} />
          </div>
        )}
        {tickets.data?.tickets.length === 0 && (
          <p className={`m-0 text-sm text-fg-muted ${PANEL_PAD}`}>No tickets on this page.</p>
        )}
        <ul className={PANEL_LIST}>
          {tickets.data?.tickets.map((row) => {
            const on = selected === row.ticket_id;
            return (
              <li
                key={row.ticket_id}
                className={`relative flex items-center gap-3 px-4 py-3 hover:bg-bg ${on ? 'bg-info-subtle shadow-[inset_2px_0_0_var(--color-accent)]' : ''}`}
              >
                <button
                  type="button"
                  aria-pressed={on}
                  className="min-w-0 flex-1 cursor-pointer border-0 bg-transparent p-0 text-left font-mono text-sm text-fg after:absolute after:inset-0"
                  onClick={() => {
                    setSelected(row.ticket_id);
                  }}
                >
                  {row.ticket_id}
                </button>
                <TicketStatus status={row.status} />
              </li>
            );
          })}
        </ul>
        {(cursor !== undefined || next != null) && (
          <div className={`flex flex-wrap gap-2 border-t border-border ${PANEL_PAD}`}>
            {cursor !== undefined && (
              <Button
                variant="secondary"
                className="h-7 text-xs"
                onClick={() => {
                  setCursors(cursors.slice(0, -1));
                }}
              >
                Previous page
              </Button>
            )}
            {next != null && (
              <Button
                variant="secondary"
                className="ml-auto h-7 text-xs"
                onClick={() => {
                  setCursors([...cursors, next]);
                }}
              >
                Next page
              </Button>
            )}
          </div>
        )}
      </Panel>
      {selected === null ? (
        <Panel titleId={emptyId} title="Ticket">
          <p className="m-0 text-sm text-fg-muted">Select a ticket to view its masked context.</p>
        </Panel>
      ) : (
        <MaskedTicket
          id={selected}
          runId={triages.get(selected)?.runId}
          start={() => {
            start(selected);
          }}
          starting={starting}
          error={triage.variables === selected ? triage.error : null}
        />
      )}
    </div>
  );
}

const VIEWS = [
  { id: 'tickets', label: 'Tickets' },
  { id: 'eval', label: 'Eval' },
] as const;
type View = (typeof VIEWS)[number]['id'];

// A two-tab list of its own: Base UI Tabs here split its shared code out of the first-load chunk.
// It wears the page head's segmented look (D-3340), as the runs range does.
export function SupportDeskPage(): JSX.Element {
  const [tab, setTab] = useState<View>('tickets');
  const base = useId();
  const tabs = useRef(new Map<View, HTMLButtonElement>());
  function onKeyDown(event: KeyboardEvent): void {
    const at = VIEWS.findIndex((view) => view.id === tab);
    const to =
      event.key === 'ArrowRight'
        ? (at + 1) % VIEWS.length
        : event.key === 'ArrowLeft'
          ? (at + VIEWS.length - 1) % VIEWS.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? VIEWS.length - 1
              : -1;
    const next = VIEWS[to];
    if (next === undefined) return;
    event.preventDefault();
    setTab(next.id);
    tabs.current.get(next.id)?.focus();
  }
  return (
    <section aria-labelledby={`${base}-title`}>
      <PageHeader
        titleId={`${base}-title`}
        eyebrow="TrustDesk · AI triage"
        title="Support desk"
        actions={
          <div
            role="tablist"
            aria-label="Support desk views"
            className="inline-flex shrink-0 overflow-hidden rounded-control border border-border-strong"
            onKeyDown={onKeyDown}
          >
            {VIEWS.map((view, i) => {
              const on = tab === view.id;
              return (
                <button
                  key={view.id}
                  ref={(node) => {
                    if (node) tabs.current.set(view.id, node);
                  }}
                  type="button"
                  role="tab"
                  id={`${base}-${view.id}-tab`}
                  aria-controls={`${base}-${view.id}`}
                  aria-selected={on}
                  tabIndex={on ? 0 : -1}
                  className={`h-7.5 cursor-pointer border-0 px-3 text-xs focus-visible:outline-offset-[-3px] ${i > 0 ? 'border-l border-border' : ''} ${
                    on
                      ? 'bg-primary text-on-primary'
                      : 'bg-transparent text-fg-muted hover:bg-hover'
                  }`}
                  onClick={() => {
                    setTab(view.id);
                  }}
                >
                  {view.label}
                </button>
              );
            })}
          </div>
        }
      />
      <div
        role="tabpanel"
        id={`${base}-tickets`}
        aria-labelledby={`${base}-tickets-tab`}
        hidden={tab !== 'tickets'}
      >
        <Tickets />
      </div>
      <div
        role="tabpanel"
        id={`${base}-eval`}
        aria-labelledby={`${base}-eval-tab`}
        hidden={tab !== 'eval'}
      >
        {tab === 'eval' && <EvalPanel />}
      </div>
    </section>
  );
}
