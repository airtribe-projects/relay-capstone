import { createHash } from 'node:crypto';
import { parseTeamsBotUrl, type EmailTemplateSet } from '@relay/contract';
import type { ClaimedDelivery, SecretReader, UnitOfWork, WebhookSendRepository } from '@relay/db';
import {
  isJsonObject,
  plainEmailAddress,
  SecretIntegrityError,
  SecretsUnavailableError,
  UpstreamError,
  WorkspaceKeyShreddedError,
  type EmailTransport,
  type SecretCipher,
} from '@relay/engine';
import type { Logger } from '../observability/logger.js';
import {
  approvalGateOf,
  notificationEmail,
  notificationText,
  renderBody,
  type ApprovalEmailLinks,
  type RunEmailFacts,
} from './notification-format.js';
import type { WebhookAttemptOutcome } from '../observability/metrics.js';
import type { TeamsBotTokens } from './teams-bot-token.js';

/**
 * Seconds to wait after each failed attempt: 10 attempts over about 3.1 days (REQ-237, D-340).
 * Each wait is jittered by up to 10% either way, so a receiver that comes back isn't hit by every
 * delivery it missed at once.
 */
export const RETRY_DELAYS_SECONDS = [
  5, 300, 1_800, 7_200, 18_000, 36_000, 50_400, 72_000, 86_400,
] as const;
/** An endpoint whose every attempt has failed for this long is disabled as `failing`. */
export const DISABLE_AFTER_SECONDS = 5 * 24 * 3_600;
/** Deliveries claimed per pass; they are sent in parallel. */
export const WEBHOOK_BATCH = 10;
/** One attempt's HTTP timeout. The lease outlasts it, so a slow receiver isn't sent to twice. */
export const WEBHOOK_TIMEOUT_MS = 10_000;
export const WEBHOOK_LEASE_SECONDS = 60;
/** When the workspace key can't be opened, the delivery waits this long, with no attempt counted. */
const RELEASE_SECONDS = 60;

export interface WebhookPost {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

/** How email channels go out (REQ-463): the worker's own transport, sender and credential. */
export interface WebhookEmail {
  /** Null when RELAY_EMAIL_TRANSPORT is none: every email delivery fails with that reason. */
  readonly transport: EmailTransport | null;
  readonly from: string | null;
  /** RELAY_EMAIL_CHANNEL_CREDENTIAL. Never logged. */
  readonly credential: string | null;
  /** RELAY_EMAIL_ALLOWED_DOMAINS, as send_email applies it; empty allows any. */
  readonly allowedDomains: readonly string[];
  /** One send's budget: the transport's own deadline, kept inside the delivery's lease. */
  readonly timeoutMs: number;
  /** The email templates and the brand, loaded once by compose (D-3080). */
  readonly templates: EmailTemplateSet;
  /** Shutdown: an email cut short is given back, not counted, like an HTTP post. */
  readonly shutdown?: AbortSignal;
}

export interface WebhookSenderRepos {
  readonly webhookSends: WebhookSendRepository;
  readonly secretReads: SecretReader;
}

/**
 * The gate visit a waiting-for-approval notice may act on (REQ-461, REQ-462, REQ-464, D-3433):
 * the pending approval at the node, only while the run is still at the event that parked it.
 */
export type PendingGateReader = (
  workspaceId: string,
  runId: string,
  nodeId: string,
  eventSeq: number,
) => Promise<{ readonly stepSeq: number; readonly openedAt: Date } | null>;

export interface ApprovalLinks {
  /** The console's origin, without /console. */
  readonly publicUrl: string;
  readonly ttlSeconds: number;
  sign(claims: {
    readonly runId: string;
    readonly nodeId: string;
    readonly stepSeq: number;
    readonly decision: 'approve' | 'reject';
    readonly email: string;
    readonly expiresAt: number;
  }): string;
  /**
   * The gate visit's step_seq and when it opened, while the run still waits at event `eventSeq`;
   * null once decided, closed, looped past or never reached.
   */
  readonly pendingGate: PendingGateReader;
}

export interface WebhookSenderDeps {
  readonly uow: UnitOfWork<WebhookSenderRepos>;
  readonly cipher: SecretCipher;
  /** One POST, through the SSRF guard; resolves with the status, throws UpstreamError when nothing came back. */
  readonly post: (req: WebhookPost) => Promise<{ readonly status: number }>;
  /** Standard Webhooks signing (the clients package's helpers, bound at the composition root). */
  readonly signing: {
    signingKey(secret: string): Buffer | null;
    signedHeaders(
      key: Buffer,
      id: string,
      timestampSeconds: number,
      body: string,
    ): Readonly<Record<string, string>>;
  };
  /** RELAY_SLACK_APPROVALS: Slack channels get Approve and Reject buttons on a pending approval. */
  readonly slackApprovals?: boolean;
  /** The gate visit chat buttons name (D-3433); without it a pending approval has no buttons. */
  readonly pendingGate?: PendingGateReader;
  /** Relay's Teams bot (REQ-462); without it a teams_bot delivery fails as unavailable. */
  readonly teams?: { readonly tokens: TeamsBotTokens; readonly shutdown?: AbortSignal };
  /** Email channels (REQ-463); without it an email delivery fails as having no transport. */
  readonly email?: WebhookEmail;
  /** RELAY_EMAIL_APPROVALS (REQ-464): an approval email gets signed Approve and Reject links. */
  readonly approvalLinks?: ApprovalLinks;
  /** RELAY_PUBLIC_URL without /console: run emails link to the run and the channel settings. */
  readonly consoleUrl?: string;
  /** This worker's lease owner id. */
  readonly owner: string;
  readonly log: Logger;
  readonly metrics?: {
    webhookAttempt(outcome: WebhookAttemptOutcome): void;
    webhookEndpointDisabled(): void;
  };
  readonly now?: () => number;
  readonly random?: () => number;
  /** True once shutdown cut the sends short: an aborted send is given back, not counted. */
  readonly stopping?: () => boolean;
}

export interface WebhookSender {
  /** Claims one batch and sends it; the number claimed, so the caller knows to go again at once. */
  pass(): Promise<number>;
  /** One retention step: finished deliveries older than `olderThanSeconds`, at most `limit`. */
  purge(olderThanSeconds: number, limit: number): Promise<number>;
}

type Attempt =
  | { readonly kind: 'sent'; readonly status: number }
  | { readonly kind: 'failed'; readonly status: number | null; readonly error: string }
  | { readonly kind: 'release' };

/**
 * Drains due webhook deliveries (REQ-237, D-340): claim with a lease, sign with the endpoint's
 * secret (Standard Webhooks), POST, record the outcome fenced on the lease. The claim and each
 * outcome are short transactions; nothing is held open across the HTTP call. A secret is opened
 * only in memory, for the one batch, and never logged.
 */
/**
 * An email delivery's idempotency key: the delivery id, how often it was redelivered by hand, and
 * the recipient. A redelivery or a changed address is a new send, so the provider must not answer
 * it from its cache (Resend keeps keys for 24 hours) or refuse it as a reused key.
 */
export function emailKey(d: Pick<ClaimedDelivery, 'id' | 'redeliveries'>, to: string): string {
  const recipient = createHash('sha256').update(to.toLowerCase()).digest('hex').slice(0, 12);
  return `${d.id}.${String(d.redeliveries)}.${recipient}`;
}

/** The opened signing key of a delivery, or why there is none. */
type SigningKey = Buffer | 'unavailable' | 'corrupt' | 'shredded';

export function createWebhookSender(deps: WebhookSenderDeps): WebhookSender {
  const now = deps.now ?? Date.now;
  const random = deps.random ?? Math.random;

  /** The opened signing key of each claimed delivery, by delivery id; or why there is none. */
  async function keysFor(batch: readonly ClaimedDelivery[]): Promise<Map<string, SigningKey>> {
    const out = new Map<string, SigningKey>();
    const workspaces = [...new Set(batch.map((d) => d.workspaceId))];
    // One shredded workspace must not fail the batch for every other tenant in it (REQ-763).
    const keyOf = async (secretReads: SecretReader, ws: string) => {
      try {
        return await secretReads.key(ws);
      } catch (err) {
        if (err instanceof WorkspaceKeyShreddedError) return 'shredded' as const;
        throw err;
      }
    };
    const wrapped = await deps.uow.transaction(async ({ secretReads }) => ({
      ok: true,
      keys: await Promise.all(
        workspaces.map(async (ws) => [ws, await keyOf(secretReads, ws)] as const),
      ),
    }));
    for (const [ws, stored] of wrapped.keys) {
      const mine = batch.filter((d) => d.workspaceId === ws);
      if (stored === 'shredded') {
        for (const d of mine) out.set(d.id, 'shredded');
        continue;
      }
      if (stored === null) {
        for (const d of mine) out.set(d.id, 'corrupt');
        continue;
      }
      let dataKey: Buffer;
      try {
        dataKey = await deps.cipher.unwrap(ws, stored);
      } catch (err) {
        if (!(err instanceof SecretsUnavailableError) && !(err instanceof SecretIntegrityError))
          throw err;
        const why = err instanceof SecretsUnavailableError ? 'unavailable' : 'corrupt';
        for (const d of mine) out.set(d.id, why);
        continue;
      }
      try {
        for (const d of mine) {
          try {
            const secret = deps.cipher.open(
              dataKey,
              { workspaceId: ws, name: `webhook:${d.endpointId}`, version: d.secretVersion },
              d.secretCiphertext,
            );
            out.set(d.id, deps.signing.signingKey(secret) ?? 'corrupt');
          } catch (err) {
            if (!(err instanceof SecretIntegrityError)) throw err;
            out.set(d.id, 'corrupt');
          }
        }
      } finally {
        dataKey.fill(0);
      }
    }
    return out;
  }

  async function attempt(
    d: ClaimedDelivery,
    key: SigningKey | undefined,
    claimedAt: number,
  ): Promise<Attempt> {
    // The org was crypto-shredded: nothing of the workspace may leave Relay on any channel, and
    // nothing will ever sign this again, so don't keep retrying (REQ-763).
    if (key === 'shredded')
      return { kind: 'failed', status: null, error: 'the workspace key was shredded' };
    // An email channel signs nothing, so its secret's state doesn't hold it back (REQ-463).
    if (d.kind === 'email') {
      if (Buffer.isBuffer(key)) key.fill(0);
      return sendEmail(d, claimedAt);
    }
    // The bot authenticates with its own app token, not the endpoint's signature (REQ-462).
    if (d.kind === 'teams_bot') {
      if (Buffer.isBuffer(key)) key.fill(0);
      return sendTeams(d);
    }
    if (key === 'unavailable' || key === undefined) return { kind: 'release' };
    if (key === 'corrupt')
      return { kind: 'failed', status: null, error: 'the signing secret does not open; rotate it' };
    const slackApprovals = deps.slackApprovals === true;
    let gateStep: number | null;
    try {
      gateStep = d.kind === 'slack' && slackApprovals ? await chatGateStep(d) : null;
    } catch (err) {
      key.fill(0);
      return gateReadFailed(d, err);
    }
    // jsonb hands back the same content each time; this string is what is signed and sent.
    const body = renderBody(d.kind, d.payload, { slackApprovals, gateStep });
    try {
      const res = await deps.post({
        url: d.url,
        headers: {
          ...deps.signing.signedHeaders(key, d.id, now() / 1_000, body),
          'user-agent': 'Relay-Webhooks/1',
        },
        body,
      });
      if (res.status >= 200 && res.status < 300) return { kind: 'sent', status: res.status };
      return {
        kind: 'failed',
        status: res.status,
        error: `receiver answered HTTP ${String(res.status)}`,
      };
    } catch (err) {
      if (!(err instanceof UpstreamError)) throw err;
      if (deps.stopping?.() === true) return { kind: 'release' };
      return { kind: 'failed', status: null, error: `${err.code}: ${err.message}` };
    } finally {
      key.fill(0);
    }
  }

  /**
   * The step_seq of the gate visit a waiting-for-approval delivery's buttons may decide: read for
   * the event's own visit, so a notice for one that ended goes out without buttons (D-3433).
   */
  async function chatGateStep(d: ClaimedDelivery): Promise<number | null> {
    const gate = approvalGateOf(d.payload);
    if (gate === null || deps.pendingGate === undefined) return null;
    const open = await deps.pendingGate(d.workspaceId, gate.runId, gate.nodeId, gate.eventSeq);
    return open?.stepSeq ?? null;
  }

  /**
   * A failed gate read is retried on the delivery's backoff like any failed send, so a lasting
   * database fault dead-letters the delivery instead of failing the pass forever.
   */
  function gateReadFailed(d: ClaimedDelivery, err: unknown): Attempt {
    deps.log.warn(
      { webhook_id: d.endpointId, delivery_id: d.id, err },
      'approval gate read failed',
    );
    const what = d.kind === 'email' ? 'approval_links_unavailable' : 'approval_gate_unavailable';
    return { kind: 'failed', status: null, error: `${what}: gate read failed` };
  }

  /**
   * An email channel's delivery (REQ-463). The key (see emailKey) stays the same across retries,
   * so a retry after a lost answer is deduped where Resend is the transport; over SMTP it becomes
   * the Message-ID. A refusal that a retry can't fix still counts as an attempt, so the endpoint
   * is disabled as failing like any other, and the reason shows on the delivery.
   */
  async function sendEmail(d: ClaimedDelivery, claimedAt: number): Promise<Attempt> {
    const email = deps.email;
    if (email?.transport == null || email.from === null)
      return {
        kind: 'failed',
        status: null,
        error: 'email_unavailable: set RELAY_EMAIL_TRANSPORT and RELAY_EMAIL_FROM on the worker',
      };
    // Resend can't send without a key; say which setting, not the send_email node's credential.
    if (email.transport.name === 'resend' && email.credential === null)
      return {
        kind: 'failed',
        status: null,
        error: 'email_unavailable: set RELAY_EMAIL_CHANNEL_CREDENTIAL to the Resend api key',
      };
    const to = plainEmailAddress(d.url.startsWith('mailto:') ? d.url.slice(7) : '');
    if (to === null)
      return { kind: 'failed', status: null, error: 'invalid_email: the channel address' };
    const allowed = email.allowedDomains;
    if (allowed.length > 0 && !allowed.includes(to.slice(to.lastIndexOf('@') + 1).toLowerCase()))
      return {
        kind: 'failed',
        status: null,
        error: 'recipient_not_allowed: the domain is not in RELAY_EMAIL_ALLOWED_DOMAINS',
      };
    const text = notificationText(d.payload);
    let links: ApprovalEmailLinks | null;
    try {
      links = await approvalLinksFor(d, to);
    } catch (err) {
      return gateReadFailed(d, err);
    }
    const consoleUrl = deps.consoleUrl ?? deps.approvalLinks?.publicUrl ?? null;
    let facts: RunEmailFacts | null;
    try {
      facts = await runFactsFor(d, consoleUrl, links);
    } catch (err) {
      // Retried on the delivery's backoff like a failed gate read, so a lasting fault dead-letters.
      deps.log.warn(
        { webhook_id: d.endpointId, delivery_id: d.id, err },
        'run details read failed',
      );
      return {
        kind: 'failed',
        status: null,
        error: `run_details_unavailable: ${err instanceof Error ? err.message : 'run read failed'}`,
      };
    }
    let body: ReturnType<typeof notificationEmail>;
    try {
      body = notificationEmail(d.payload, {
        templates: email.templates,
        consoleUrl,
        links,
        facts,
      });
    } catch (err) {
      // A template that fails to render is a failed attempt, so it backs off and dead-letters like
      // any send. The send's catch below rethrows anything that is not an upstream answer.
      deps.log.warn({ webhook_id: d.endpointId, delivery_id: d.id, err }, 'email render failed');
      return {
        kind: 'failed',
        status: null,
        error: `template_failed: ${err instanceof Error ? err.message : 'render failed'}`,
      };
    }
    // The lease began at the claim, not here: the lookups above spent some of it, and an SMTP
    // send still running when another worker reclaims the delivery can't be taken back.
    const left = claimedAt + (WEBHOOK_LEASE_SECONDS - 10) * 1_000 - now();
    if (left < 1_000) return { kind: 'release' };
    const budget = AbortSignal.timeout(Math.min(email.timeoutMs, left));
    try {
      const receipt = await email.transport.send(
        { from: email.from, to, subject: `Relay: ${text}`.slice(0, 200), ...body },
        {
          idempotencyKey: emailKey(d, to),
          credential: email.credential,
          signal: email.shutdown === undefined ? budget : AbortSignal.any([email.shutdown, budget]),
        },
      );
      return { kind: 'sent', status: receipt.status };
    } catch (err) {
      if (!(err instanceof UpstreamError)) throw err;
      if (deps.stopping?.() === true) return { kind: 'release' };
      return { kind: 'failed', status: err.status ?? null, error: `${err.code}: ${err.message}` };
    }
  }

  /**
   * The run row's facts for the two emails that show them (REQ-728, D-3078): a failed run's and
   * an approval's with links, both only with a console URL. A run that is gone is an error.
   */
  async function runFactsFor(
    d: ClaimedDelivery,
    consoleUrl: string | null,
    links: ApprovalEmailLinks | null,
  ): Promise<RunEmailFacts | null> {
    const data = isJsonObject(d.payload) && isJsonObject(d.payload.data) ? d.payload.data : {};
    if (consoleUrl === null || typeof data.run_id !== 'string') return null;
    if (links === null && data.to_status !== 'failed') return null;
    const runId = data.run_id;
    const node = typeof data.current_node_id === 'string' ? data.current_node_id : null;
    const { facts } = await deps.uow.transaction(async ({ webhookSends }) => ({
      ok: true,
      facts: await webhookSends.runFacts(d.workspaceId, runId, node),
    }));
    if (facts === null) throw new Error('the run is gone');
    return facts;
  }

  /**
   * Approve and Reject links for a pending approval's email (REQ-464, D-1497), signed for this
   * channel's address and the gate's exact step. A gate decided before the send gets none: the
   * links would only answer "already decided". The expiry counts from when the gate opened, so
   * every retry of the delivery signs the same tokens and sends the same body under its
   * idempotency key. A first attempt for a gate older than the link lifetime gets none; a retry
   * keeps its expired links, which the verifier refuses, so its body still matches the first.
   */
  async function approvalLinksFor(
    d: ClaimedDelivery,
    to: string,
  ): Promise<ApprovalEmailLinks | null> {
    const links = deps.approvalLinks;
    const gate = links === undefined ? null : approvalGateOf(d.payload);
    if (links === undefined || gate === null) return null;
    const open = await links.pendingGate(d.workspaceId, gate.runId, gate.nodeId, gate.eventSeq);
    if (open === null) return null;
    const { stepSeq } = open;
    const expiresAt = Math.floor(open.openedAt.getTime() / 1_000) + links.ttlSeconds;
    if (d.attempts === 0 && expiresAt <= Math.floor(now() / 1_000)) return null;
    const url = (decision: 'approve' | 'reject') =>
      `${links.publicUrl}/console/#/approvals/confirm?t=${links.sign({
        runId: gate.runId,
        nodeId: gate.nodeId,
        stepSeq,
        decision,
        email: to,
        expiresAt,
      })}`;
    return {
      approve: url('approve'),
      reject: url('reject'),
      to,
      expiresAt: new Date(expiresAt * 1_000).toISOString(),
    };
  }

  /**
   * A teams_bot delivery (REQ-462 part two): the bot's card, posted to the conversation's Bot
   * Connector URL with the bot's app token. The URL is checked against Microsoft's hosts again
   * here, so the token is never sent anywhere else, whatever the row says. A 401 drops the token,
   * so the retry fetches a fresh one.
   */
  async function sendTeams(d: ClaimedDelivery): Promise<Attempt> {
    const teams = deps.teams;
    let gateStep: number | null;
    try {
      gateStep = await chatGateStep(d);
    } catch (err) {
      return gateReadFailed(d, err);
    }
    if (teams === undefined)
      return {
        kind: 'failed',
        status: null,
        error: 'teams_unavailable: set RELAY_TEAMS_APPROVALS and the bot settings on the worker',
      };
    if (parseTeamsBotUrl(d.url) === null)
      return {
        kind: 'failed',
        status: null,
        error: "invalid_request: not a Bot Connector URL on Microsoft's hosts",
      };
    let token: string;
    try {
      token = await teams.tokens.get(deps.teams?.shutdown);
    } catch (err) {
      if (!(err instanceof UpstreamError)) throw err;
      if (deps.stopping?.() === true) return { kind: 'release' };
      return { kind: 'failed', status: null, error: `teams_token: ${err.code}: ${err.message}` };
    }
    try {
      const res = await deps.post({
        url: d.url,
        headers: { authorization: `Bearer ${token}`, 'user-agent': 'Relay-Webhooks/1' },
        body: renderBody('teams_bot', d.payload, { gateStep }),
      });
      if (res.status >= 200 && res.status < 300) return { kind: 'sent', status: res.status };
      if (res.status === 401) teams.tokens.drop(token);
      return {
        kind: 'failed',
        status: res.status,
        error: `Bot Connector answered HTTP ${String(res.status)}`,
      };
    } catch (err) {
      if (!(err instanceof UpstreamError)) throw err;
      if (deps.stopping?.() === true) return { kind: 'release' };
      return { kind: 'failed', status: null, error: `${err.code}: ${err.message}` };
    }
  }

  interface Settled {
    /** Null when another worker took the lease, so nothing was written. */
    readonly settled: WebhookAttemptOutcome | null;
    readonly endpointDisabled: boolean;
  }

  function retryAt(attemptsBefore: number): Date | null {
    const base = RETRY_DELAYS_SECONDS[attemptsBefore];
    if (base === undefined) return null;
    const jittered = base * (0.9 + random() * 0.2);
    return new Date(now() + Math.round(jittered * 1_000));
  }

  async function record(d: ClaimedDelivery, a: Attempt): Promise<void> {
    const log = deps.log.child({ webhook_id: d.endpointId, delivery_id: d.id });
    const next = a.kind === 'failed' ? retryAt(d.attempts) : null;
    const { settled, endpointDisabled } = await deps.uow.transaction(
      async ({ webhookSends }): Promise<Settled & { ok: true }> => {
        if (a.kind === 'release') {
          const at = new Date(now() + RELEASE_SECONDS * 1_000);
          const held = await webhookSends.release(d.id, deps.owner, at);
          return { ok: true, settled: held ? 'released' : null, endpointDisabled: false };
        }
        if (a.kind === 'sent') {
          const held = await webhookSends.succeeded(d.id, deps.owner, a.status);
          return { ok: true, settled: held ? 'succeeded' : null, endpointDisabled: false };
        }
        const out = await webhookSends.failed(d.id, deps.owner, {
          status: a.status,
          error: a.error,
          retryAt: next,
          disableAfterSeconds: DISABLE_AFTER_SECONDS,
        });
        const outcome = next === null ? 'dead' : 'retrying';
        return {
          ok: true,
          settled: out.leaseLost ? null : outcome,
          endpointDisabled: out.endpointDisabled,
        };
      },
    );
    // Counted and logged after COMMIT: a settle that rolls back, or a deadlock retry of its
    // callback, must not count an outcome that was never stored.
    if (settled === null) {
      if (a.kind === 'sent')
        log.warn({}, 'webhook delivered, but another worker took the lease meanwhile');
      else if (a.kind === 'failed')
        log.warn({}, 'webhook attempt failed after another worker took the lease');
      return;
    }
    deps.metrics?.webhookAttempt(settled);
    if (a.kind !== 'failed') return;
    log.info(
      { status: a.status, attempts: d.attempts + 1, gave_up: next === null },
      'webhook attempt failed',
    );
    if (endpointDisabled) {
      deps.metrics?.webhookEndpointDisabled();
      log.warn({}, 'webhook endpoint disabled: every attempt failed for the whole window');
    }
  }

  return {
    async pass() {
      // Read before the claim's transaction stamps the lease, so the lease ends no earlier.
      const claimedAt = now();
      const { batch } = await deps.uow.transaction(async ({ webhookSends }) => ({
        ok: true,
        batch: await webhookSends.claim(deps.owner, WEBHOOK_LEASE_SECONDS, WEBHOOK_BATCH),
      }));
      if (batch.length === 0) return 0;
      const keys = await keysFor(batch);
      const released = batch.filter((d) => {
        const k = keys.get(d.id);
        return k === undefined || k === 'unavailable';
      }).length;
      // One line a pass, however many deliveries wait on the key.
      if (released > 0)
        deps.log.warn({ released }, "webhooks not sent: the workspace key can't be opened now");
      // Settle every claimed delivery before failing the pass, so shutdown can't close the pool
      // under a sibling that is still recording its outcome.
      const settled = await Promise.allSettled(
        batch.map(async (d) => {
          await record(d, await attempt(d, keys.get(d.id), claimedAt));
        }),
      );
      const failed = settled.find((r) => r.status === 'rejected');
      if (failed !== undefined) throw failed.reason;
      return batch.length;
    },
    async purge(olderThanSeconds, limit) {
      const { n } = await deps.uow.transaction(async ({ webhookSends }) => ({
        ok: true,
        n: await webhookSends.purge(olderThanSeconds, limit),
      }));
      return n;
    },
  };
}
