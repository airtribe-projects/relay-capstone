import {
  AI_DRIFT_EVENT_TYPE,
  AI_ENUM_DRIFT_EVENT_TYPE,
  readableUtc,
  REDACTED,
  renderEmailTemplate,
  SLACK_APPROVE_ACTION,
  SLACK_REASON_ACTION,
  SLACK_REJECT_ACTION,
  SlackButtonValue,
  teamsLineCard,
  teamsPendingCard,
  type EmailTemplateSet,
  type RenderedTemplate,
} from '@relay/contract';
import type { ClaimedDelivery, RunEmailFacts } from '@relay/db';
import { isJsonObject, scrubText } from '@relay/engine';

type Kind = ClaimedDelivery['kind'];

const record = (v: unknown): Record<string, unknown> => (isJsonObject(v) ? v : {});

/**
 * Ids and codes come from definitions and run data. Keeping only plain id characters means no
 * chat markup (Slack `<!channel>`, links, Markdown) can ride along into the message. Dots go too,
 * so an id like `pay.evil-example.com` can't become an auto-linked bare domain.
 */
const plain = (v: unknown): string | null =>
  typeof v === 'string' && v !== '' ? v.replace(/[^\w:-]/g, '_').slice(0, 100) : null;

/** A repeat of a waiting gate's notification says why it came again (REQ-488 part two). */
function noticePrefix(notice: unknown): string {
  const n = record(notice);
  if (n.kind === 'reminder' && typeof n.number === 'number' && Number.isSafeInteger(n.number))
    return `Reminder ${String(n.number)}: `;
  if (n.kind === 'escalated') return 'Escalated: ';
  return '';
}

const escalationLine = (notice: unknown): string =>
  record(notice).kind === 'escalated' ? ' Backup approvers can now decide it.' : '';

const DRIVER_TEXT = new Map([
  ['more_runs', 'more runs than usual'],
  ['repair_calls', 'more model calls per run (repair calls)'],
  ['more_tokens_per_call', 'more tokens per call'],
  ['pricier_model', 'a pricier model'],
  ['price_change', 'a higher price per token'],
]);

/** Micro-dollars as dollars and cents; digits only, so nothing else can ride along. */
function dollars(v: unknown): string {
  if (typeof v !== 'string' || !/^\d{1,19}$/.test(v)) return 'an unknown amount';
  const cents = (BigInt(v) + 5_000n) / 10_000n;
  return `$${(cents / 100n).toString()}.${(cents % 100n).toString().padStart(2, '0')}`;
}

const isDay = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);

/** A spend anomaly flag (REQ-598): what, on which day, against what usual, and why. */
function anomalyText(data: Record<string, unknown>): string {
  const kind = data.subject_kind === 'model' ? 'model' : 'workflow';
  const subject = plain(data.subject) ?? 'unknown';
  const day = isDay(data.day) ? data.day : 'an unknown day';
  const what = data.metric === 'cost_per_run' ? 'AI cost per run' : 'AI spend';
  const driver = typeof data.driver === 'string' ? DRIVER_TEXT.get(data.driver) : undefined;
  const why = driver === undefined ? '' : `, mostly from ${driver}`;
  return `AI spend anomaly: ${what} of ${kind} ${subject} on ${day} was ${dollars(data.value_micros)} against a usual ${dollars(data.median_micros)}${why}.`;
}

/**
 * The weekly digest (REQ-599): the week, its spend against the week before and how many
 * suggestions wait. Built from days and digits only; the workflows and models stay in the body.
 */
function digestText(data: Record<string, unknown>): string {
  const from = isDay(data.from) ? data.from : 'an unknown day';
  const to = isDay(data.to) ? data.to : 'an unknown day';
  const pct = data.change_pct;
  const change =
    typeof pct === 'number' && Number.isSafeInteger(pct)
      ? ` (${pct > 0 ? '+' : ''}${String(pct)}% on the week before)`
      : '';
  const n = Array.isArray(data.suggestions) ? data.suggestions.length : 0;
  const tail =
    n === 0 ? 'No suggestions.' : `${String(n)} suggestion${n === 1 ? '' : 's'} to review.`;
  return `AI spend for ${from} to ${to}: ${dollars(data.week_micros)}${change}. ${tail}`;
}

/** A share from 0 to 1 as a whole percent ("under 1%" for a sliver); anything else is unknown. */
function percent(v: unknown): string {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) return 'an unknown share';
  if (v > 0 && v < 0.005) return 'under 1%';
  return `${String(Math.round(v * 100))}%`;
}

/** A step count with a trailing space, or nothing when it isn't a whole number. */
const count = (v: unknown): string =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? `${String(v)} ` : '';

/**
 * An AI step drift flag (REQ-376): which step of which workflow, the day's repaired or
 * schema-failed share against the 7 days before. Ids go through `plain`, numbers are rebuilt,
 * so nothing from the payload reaches the channel as given.
 */
function driftText(data: Record<string, unknown>): string {
  const node = plain(data.node_id) ?? 'unknown';
  const workflow = plain(data.workflow_id) ?? 'unknown';
  const day = isDay(data.day) ? data.day : 'an unknown day';
  const baseSteps = count(data.baseline_steps);
  const base = baseSteps === '' ? '' : ` of ${baseSteps.trimEnd()}`;
  return `AI step drift: step ${node} of workflow ${workflow} on ${day} had ${percent(data.rate)} of its ${count(data.steps)}ended steps repaired or failing the schema, against ${percent(data.baseline_rate)}${base} over the 7 days before.`;
}

/** A whole count above zero as digits, or null. */
const positive = (v: unknown): string | null =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? String(v) : null;

/** An enum value given as JSON text, as plain id characters; anything else is unknown. */
function enumValue(v: unknown): string {
  if (typeof v !== 'string') return 'unknown';
  try {
    const parsed: unknown = JSON.parse(v);
    if (typeof parsed === 'string') return plain(parsed) ?? 'unknown';
    if (typeof parsed === 'number' || typeof parsed === 'boolean' || parsed === null)
      return plain(String(parsed)) ?? 'unknown';
  } catch {
    // Not JSON text: say so rather than pass the text on.
  }
  return 'unknown';
}

/**
 * An enum spread flag (D-1930): which step, field and value, its share of the day's declared
 * answers against the 7 days before. Built from filtered ids and rebuilt numbers only.
 */
function enumDriftText(data: Record<string, unknown>): string {
  const node = plain(data.node_id) ?? 'unknown';
  const workflow = plain(data.workflow_id) ?? 'unknown';
  const field = plain(data.field) ?? 'unknown';
  const day = isDay(data.day) ? data.day : 'an unknown day';
  const total = positive(data.total);
  const base = positive(data.baseline_total);
  return `AI enum drift: step ${node} of workflow ${workflow} answered ${field} = ${enumValue(data.value)} in ${percent(data.share)} of ${total ?? 'its'} declared answers on ${day}, against ${percent(data.baseline_share)}${base === null ? '' : ` of ${base}`} over the 7 days before.`;
}

/** One line for a person, from a delivery's stored payload (REQ-440). */
export function notificationText(payload: unknown): string {
  const body = record(payload);
  if (body.type === 'notification.test')
    return 'Test notification from Relay: this channel is connected.';
  const data = record(body.data);
  if (body.type === 'ai.spend_anomaly') return anomalyText(data);
  if (body.type === 'ai.spend_digest') return digestText(data);
  if (body.type === AI_DRIFT_EVENT_TYPE) return driftText(data);
  if (body.type === AI_ENUM_DRIFT_EVENT_TYPE) return enumDriftText(data);
  const run = plain(data.run_id) ?? 'unknown';
  const workflow = plain(data.workflow_id) ?? 'unknown';
  const node = plain(data.current_node_id);
  const at = node === null ? '' : ` at step ${node}`;
  const subject = `Run ${run} of workflow ${workflow}`;
  switch (data.to_status) {
    case 'failed': {
      const code = plain(data.error_code);
      return `${subject} failed${at}${code === null ? '' : ` (${code})`}.`;
    }
    case 'waiting_approval':
      return `${noticePrefix(data.notice)}${subject} is waiting for approval${at}.${escalationLine(data.notice)}`;
    default:
      return `${subject} is now ${plain(data.to_status) ?? 'unknown'}.`;
  }
}

/** A pending approval's signed links for an email (REQ-464 part two). */
export interface ApprovalEmailLinks {
  readonly approve: string;
  readonly reject: string;
  /** The channel address the links are signed for. */
  readonly to: string;
  /** ISO time the links stop working. */
  readonly expiresAt: string;
}

/** What the run row adds to a failed run or approval email (REQ-728, D-3078): from @relay/db. */
export type { RunEmailFacts };

/** "under 1s", "45s", "3m 05s", "2h 14m", "1d 3h": a run's length, to the largest two units. */
export function readableDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) throw new Error('run duration is negative or not a number');
  const s = Math.floor(ms / 1_000);
  if (s === 0) return 'under 1s';
  const pad = (n: number) => String(n).padStart(2, '0');
  if (s < 60) return `${String(s)}s`;
  if (s < 3_600) return `${String(Math.floor(s / 60))}m ${pad(s % 60)}s`;
  if (s < 86_400) return `${String(Math.floor(s / 3_600))}h ${pad(Math.floor(s / 60) % 60)}m`;
  return `${String(Math.floor(s / 86_400))}d ${String(Math.floor(s / 3_600) % 24)}h`;
}

/** Started, duration and attempts of a failed run; the duration ends at the event when unfinished. */
function failureFacts(facts: RunEmailFacts, eventAt: string) {
  const attempts = facts.stepAttempt === null ? 'none' : String(facts.stepAttempt);
  if (facts.startedAt === null) return { started: 'not started', duration: 'none', attempts };
  const end = facts.finishedAt ?? new Date(eventAt);
  return {
    started: readableUtc(facts.startedAt.toISOString()),
    // A clock that ran backwards reads as no time, rather than a dead-lettered send.
    duration: readableDuration(Math.max(0, end.getTime() - facts.startedAt.getTime())),
    attempts,
  };
}

// eslint-disable-next-line no-control-regex -- control characters are what this removes
const CONTROLS = /[\u0000-\u001f\u007f\u2028\u2029]+/g;
const oneLine = (s: string, max: number): string => {
  const flat = s.replace(CONTROLS, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};
const SUMMARY_FIELDS = 5;

/** The definition's redaction rules (REQ-571); a block that isn't an object is a broken snapshot. */
function redactionRules(block: unknown) {
  if (block === null || block === undefined) return { paths: [], patterns: [] };
  if (!isJsonObject(block)) throw new Error('run redaction block is not an object');
  const strings = (v: unknown) =>
    Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  return {
    paths: strings(block.paths).map((p) => p.split('.')),
    patterns: strings(block.patterns),
  };
}

/** One value as a few words: scalars as text, lists and objects only as a count. */
function shortValue(v: unknown, patterns: readonly string[]): string {
  if (typeof v === 'string') return `"${oneLine(scrubText(v, patterns), 60)}"`;
  if (typeof v === 'number' || typeof v === 'boolean' || v === null) {
    return oneLine(scrubText(String(v), patterns), 60);
  }
  if (Array.isArray(v)) return `[${String(v.length)} item${v.length === 1 ? '' : 's'}]`;
  const n = isJsonObject(v) ? Object.keys(v).length : 0;
  return `{${String(n)} field${n === 1 ? '' : 's'}}`;
}

/**
 * The run's input in one line for an approval email (REQ-728): the first fields with short
 * values. A field the workflow's redaction paths cover reads `[Redacted]` and its patterns mask
 * the text, as for an AI prompt; nested values show only their size, so a deeper rule can't leak.
 */
export function inputSummary(input: unknown, redaction: unknown): string {
  const { paths, patterns } = redactionRules(redaction);
  const covered = (target: readonly string[]) =>
    paths.some(
      (r) => r.length <= target.length && r.every((seg, i) => seg === '*' || seg === target[i]),
    );
  if (covered(['trigger', 'body'])) return REDACTED;
  if (!isJsonObject(input)) return shortValue(input, patterns);
  const keys = Object.keys(input);
  if (keys.length === 0) return 'none';
  const shown = keys.slice(0, SUMMARY_FIELDS).map((k) => {
    const value = covered(['trigger', 'body', k]) ? REDACTED : shortValue(input[k], patterns);
    return `${oneLine(scrubText(k, patterns), 40)}: ${value}`;
  });
  const more = keys.length - shown.length;
  return `${shown.join(', ')}${more > 0 ? `, and ${String(more)} more` : ''}`;
}

/** "failed (http_5xx)", "waiting approval": the run's status as words, with a failure's code. */
function statusWords(data: Record<string, unknown>): string {
  const status = (plain(data.to_status) ?? 'unknown').replaceAll('_', ' ');
  const code = data.to_status === 'failed' ? plain(data.error_code) : null;
  return code === null ? status : `${status} (${code})`;
}

/**
 * An email channel's text and HTML from the email templates (D-3080): the event line, then for
 * a run its workflow, run, step, status and time (D-3076), with Approve and Reject for a pending
 * approval and View run and the notification settings when the console URL is known.
 */
export function notificationEmail(
  payload: unknown,
  opts: {
    readonly templates: EmailTemplateSet;
    readonly consoleUrl: string | null;
    readonly links: ApprovalEmailLinks | null;
    /** The run row's facts; needed for a failed run or an approval with a console URL. */
    readonly facts: RunEmailFacts | null;
  },
): RenderedTemplate {
  const line = notificationText(payload);
  const body = record(payload);
  const data = record(body.data);
  const run = plain(data.run_id);
  const { consoleUrl, links } = opts;
  const at = typeof body.timestamp === 'string' ? body.timestamp : '';
  // The sender reads the run for exactly these emails, so a missing read is a bug.
  const facts = () => {
    if (opts.facts === null) throw new Error('run email details were not read');
    return opts.facts;
  };
  const runUrl = consoleUrl === null || run === null ? null : `${consoleUrl}/console/#/runs/${run}`;
  // Email channels are outbound webhooks of kind email, so that page is where they're changed.
  const about = (base: string) => ({
    workflow: plain(data.workflow_id) ?? 'unknown',
    run_id: run ?? 'unknown',
    step: plain(data.current_node_id) ?? 'none',
    at: readableUtc(at),
    settings_url: `${base}/console/#/settings/outbound-webhooks`,
  });
  if (links !== null) {
    // Links come only with a console URL and a gate's run id, so this is a bug, not an event.
    if (runUrl === null || consoleUrl === null)
      throw new Error('approval email links without a run link');
    return renderEmailTemplate(
      opts.templates,
      'notification-approval',
      {
        line,
        approve_url: links.approve,
        reject_url: links.reject,
        run_url: runUrl,
        to: links.to,
        expires_at: readableUtc(links.expiresAt),
        input: inputSummary(facts().input, facts().redaction),
        ...about(consoleUrl),
      },
      'Relay',
    );
  }
  if (runUrl !== null && consoleUrl !== null && data.to_status === 'failed')
    return renderEmailTemplate(
      opts.templates,
      'notification-run-failed',
      {
        line,
        run_url: runUrl,
        status: statusWords(data),
        ...about(consoleUrl),
        ...failureFacts(facts(), at),
      },
      'Relay',
    );
  if (runUrl !== null && consoleUrl !== null)
    return renderEmailTemplate(
      opts.templates,
      'notification-run',
      { line, run_url: runUrl, status: statusWords(data), ...about(consoleUrl) },
      'Relay',
    );
  return renderEmailTemplate(opts.templates, 'notification', { line }, 'Relay');
}

/**
 * The run, gate node and run event a waiting-for-approval event names, for the read of the gate
 * visit its links and buttons may decide (REQ-464, D-3433). The event's `seq` is what tells this
 * visit from a later one at the same node.
 */
export function approvalGateOf(
  payload: unknown,
): { runId: string; nodeId: string; eventSeq: number } | null {
  const gate = gateOf(payload);
  const seq = record(record(payload).data).seq;
  if (gate === null || typeof seq !== 'number' || !Number.isInteger(seq) || seq < 1) return null;
  return { runId: gate.r, nodeId: gate.n, eventSeq: seq };
}

/** The run and gate a waiting-for-approval event names, when both are usable as a button value. */
function gateOf(payload: unknown): { readonly r: string; readonly n: string } | null {
  const body = record(payload);
  // The event type, not only the status, so no other event that carries the status gets buttons.
  if (body.type !== 'run.waiting_approval') return null;
  const data = record(body.data);
  if (data.to_status !== 'waiting_approval') return null;
  const value = SlackButtonValue.safeParse({ r: data.run_id, n: data.current_node_id });
  return value.success ? value.data : null;
}

type BoundGate = { readonly r: string; readonly n: string; readonly s: number };

/** The buttons' gate: the event's run and node, and the visit's step_seq the sender read. */
function boundGate(payload: unknown, gateStep: number | null | undefined): BoundGate | null {
  const gate = gateOf(payload);
  return gate === null || gateStep == null ? null : { r: gate.r, n: gate.n, s: gateStep };
}

/**
 * A pending approval as a Slack message people can act on (REQ-461 part three, D-1354): the
 * line, a reason box and Approve and Reject buttons. A press goes to the Slack app's
 * interactivity URL, which the api checks and decides as the person's linked Relay user. All
 * text is plain_text, so nothing from run data is read as markup.
 */
function slackApproval(text: string, gate: BoundGate): Record<string, unknown> {
  const value = JSON.stringify(gate);
  return {
    text,
    blocks: [
      { type: 'section', text: { type: 'plain_text', text } },
      {
        type: 'input',
        optional: true,
        label: { type: 'plain_text', text: 'Reason (needed to reject)' },
        element: {
          type: 'plain_text_input',
          action_id: SLACK_REASON_ACTION,
          multiline: true,
          max_length: 1_000,
        },
      },
      {
        type: 'actions',
        elements: [
          {
            type: 'button',
            action_id: SLACK_APPROVE_ACTION,
            style: 'primary',
            text: { type: 'plain_text', text: 'Approve' },
            value,
          },
          {
            type: 'button',
            action_id: SLACK_REJECT_ACTION,
            style: 'danger',
            text: { type: 'plain_text', text: 'Reject' },
            value,
          },
        ],
      },
    ],
  };
}

/** One Adaptive Card as a Bot Framework message activity, the shape both Teams paths take. */
function teamsMessage(card: Record<string, unknown>): Record<string, unknown> {
  return {
    type: 'message',
    attachments: [
      {
        contentType: 'application/vnd.microsoft.card.adaptive',
        contentUrl: null,
        content: {
          $schema: 'http://adaptivecards.io/schemas/adaptive-card.json',
          type: 'AdaptiveCard',
          version: '1.4',
          ...card,
        },
      },
    ],
  };
}

export interface RenderOptions {
  /** RELAY_SLACK_APPROVALS: a Slack channel's pending approval comes with buttons (REQ-461). */
  readonly slackApprovals?: boolean;
  /**
   * The step_seq of the gate visit this event parked the run at, while it still waits; null or
   * absent once it has ended, so a notice for an earlier visit never gets buttons (D-3433).
   */
  readonly gateStep?: number | null;
}

/**
 * The bytes an endpoint gets: the stored Standard Webhooks body as is, or a chat message. Slack
 * incoming webhooks take `{text}`, or Block Kit with buttons for a pending approval when Slack
 * approvals are on; Teams workflow webhooks take a message with one Adaptive Card, and Relay's
 * Teams bot the same message, with buttons on a pending approval. Buttons name the gate visit
 * (`opts.gateStep`), so a press decides that visit and no later one.
 */
export function renderBody(kind: Kind, payload: unknown, opts: RenderOptions = {}): string {
  switch (kind) {
    case 'standard':
      return JSON.stringify(payload);
    case 'slack': {
      const text = notificationText(payload);
      const gate = opts.slackApprovals === true ? boundGate(payload, opts.gateStep) : null;
      return JSON.stringify(gate === null ? { text } : slackApproval(text, gate));
    }
    // The sender emails the plain line itself (REQ-463); this is never posted anywhere.
    case 'email':
      return notificationText(payload);
    case 'teams':
      return JSON.stringify(
        teamsMessage({
          body: [{ type: 'TextBlock', text: notificationText(payload), wrap: true }],
        }),
      );
    // Only the bot's own card can carry buttons; every other event is the same one-line card.
    case 'teams_bot': {
      const text = notificationText(payload);
      const gate = boundGate(payload, opts.gateStep);
      return JSON.stringify(
        teamsMessage(gate === null ? teamsLineCard(text) : teamsPendingCard(text, gate)),
      );
    }
  }
}
