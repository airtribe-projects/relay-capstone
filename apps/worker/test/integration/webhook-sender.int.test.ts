import { createHmac, randomBytes } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { teamsBotUrl, type WebhookEventType } from '@relay/contract';
import type pg from 'pg';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createLocalSecretCipher,
  createSsrfGuardedAgent,
  exchange,
  fetchClientCredentialsToken,
  loadEmailTemplates,
  signApprovalLink,
  signedHeaders,
  signingKey,
  verifyApprovalLink,
} from '@relay/clients';
import {
  createApprovalRepository,
  createDb,
  createPool,
  createSecretReader,
  createUnitOfWork,
  createWebhookSendRepository,
  type WebhookSendRepository,
} from '@relay/db';
import {
  SecretsUnavailableError,
  UpstreamError,
  type EmailMessage,
  type EmailSendOptions,
  type SecretCipher,
} from '@relay/engine';
import { insertWorkflow } from '../../../../test/harness/builders.js';
import { createTestDatabase, type TestDatabase } from '../../../../test/harness/test-db.js';
import {
  createWebhookSender,
  DISABLE_AFTER_SECONDS,
  RETRY_DELAYS_SECONDS,
  emailKey,
  type ApprovalLinks,
  type PendingGateReader,
  type WebhookEmail,
  type WebhookPost,
  type WebhookSender,
} from '../../src/services/webhook-sender.js';
import { createTeamsBotTokens, type TeamsBotTokens } from '../../src/services/teams-bot-token.js';
import { ALL_WORKSPACES } from '../../src/tenancy/worker-scope.js';

const TEMPLATES = loadEmailTemplates(new URL('../../../../', import.meta.url));

// REQ-237 part two, D-340: workers drain due deliveries with a lease, sign them (Standard
// Webhooks), retry with backoff for about three days, give up as `dead`, and disable an endpoint
// that has failed for the whole window. Runs as the relay_worker role, so its grants are proven.

const KEK = Buffer.alloc(32, 9);
const WS = 'ws_default';
const ENDPOINT = `whk_${'a'.repeat(24)}`;
const suffix = randomBytes(4).toString('hex');
const WORKER_LOGIN = `relay_worker_wh_${suffix}`;
const PASSWORD = randomBytes(12).toString('hex');
const log = pino({ level: 'silent' });

interface Received {
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

let db: TestDatabase;
let workerPool: pg.Pool;
let server: Server;
let base: string;
let secret: string;
const received: Received[] = [];
let answer = 200;
let hang = false;
let onReceived: (() => void) | null = null;
let workflowId: string;

function urlAs(login: string): string {
  const u = new URL(db.url);
  u.username = login;
  u.password = PASSWORD;
  return u.toString();
}

beforeAll(async () => {
  db = await createTestDatabase();
  await db.pool.query(
    `CREATE ROLE ${WORKER_LOGIN} LOGIN PASSWORD '${PASSWORD}' IN ROLE relay_worker`,
  );
  workerPool = createPool(
    {
      connectionString: urlAs(WORKER_LOGIN),
      max: 4,
      applicationName: 'relay-worker:webhooks',
      statementTimeoutMs: 5_000,
      idleInTransactionTimeoutMs: 15_000,
    },
    { onIdleClientError: () => undefined },
  );
  // The workspace key and the endpoint's sealed secret, as the api writes them.
  const cipher = createLocalSecretCipher(KEK);
  const { dataKey, wrapped } = await cipher.newKey(WS);
  await db.pool.query(
    'INSERT INTO workspace_keys (workspace_id, kek_id, wrapped_key) VALUES ($1, $2, $3)',
    [WS, wrapped.kekId, wrapped.wrappedKey],
  );
  secret = `whsec_${randomBytes(32).toString('base64')}`;
  const sealed = cipher.seal(
    dataKey,
    { workspaceId: WS, name: `webhook:${ENDPOINT}`, version: 1 },
    secret,
  );
  dataKey.fill(0);
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      received.push({ headers: req.headers, body: Buffer.concat(chunks).toString() });
      onReceived?.();
      if (hang) return;
      res.statusCode = answer;
      res.end('ok');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (addr === null || typeof addr === 'string') throw new Error('receiver has no port');
  base = `http://127.0.0.1:${String(addr.port)}`;
  await db.pool.query(
    `INSERT INTO webhook_endpoints (id, workspace_id, url, event_types, secret_ciphertext)
     VALUES ($1, $2, $3, '{run.succeeded,run.waiting_approval}', $4)`,
    [ENDPOINT, WS, `${base}/hook?token=t`, sealed],
  );
  workflowId = await insertWorkflow(db.pool);
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await workerPool.end();
  await db.drop();
});
beforeEach(async () => {
  received.length = 0;
  answer = 200;
  hang = false;
  onReceived = null;
  await db.pool.query('DELETE FROM webhook_deliveries');
  await db.pool.query(
    `UPDATE webhook_endpoints SET failing_since = NULL, disabled_at = NULL, disabled_reason = NULL`,
  );
});

let n = 0;
async function delivery(
  fields: Record<string, unknown> = {},
  type: WebhookEventType = 'run.succeeded',
): Promise<string> {
  n += 1;
  const id = `msg_${n.toString(16).padStart(24, '0')}`;
  await db.pool.query(
    `INSERT INTO webhook_deliveries (id, workspace_id, endpoint_id, event_id, event_type, payload)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, WS, ENDPOINT, `1-${String(n)}`, type, { type, data: { run_id: `run_${String(n)}` } }],
  );
  for (const [k, v] of Object.entries(fields)) {
    await db.pool.query(`UPDATE webhook_deliveries SET ${k} = $2 WHERE id = $1`, [id, v]);
  }
  return id;
}

/** A run row with this id, so an email that shows the run's details can read them (REQ-728). */
async function realRun(id: string, input: unknown = {}): Promise<void> {
  const res = await db.pool.query(
    `INSERT INTO runs (id, workflow_id, definition_snapshot, status, trigger_type, input, trace_id)
     SELECT $1, w.id, w.definition, 'queued', 'manual', $3, $4 FROM workflows w WHERE w.id = $2`,
    [id, workflowId, input, randomBytes(16).toString('hex')],
  );
  if (res.rowCount !== 1) throw new Error(`run ${id} was not written`);
}

async function row(id: string) {
  const res = await db.pool.query<{
    state: string;
    attempts: number;
    next_attempt_at: Date | number;
    last_status: number | null;
    last_error: string | null;
    delivered_at: Date | null;
    lease_owner: string | null;
  }>('SELECT * FROM webhook_deliveries WHERE id = $1', [id]);
  const r = res.rows[0];
  if (r === undefined) throw new Error(`no delivery ${id}`);
  return r;
}

async function endpoint() {
  const res = await db.pool.query<{
    failing_since: Date | null;
    disabled_reason: string | null;
  }>('SELECT failing_since, disabled_reason FROM webhook_endpoints WHERE id = $1', [ENDPOINT]);
  const r = res.rows[0];
  if (r === undefined) throw new Error('no endpoint');
  return r;
}

function sender(
  opts: {
    owner?: string;
    cipher?: SecretCipher;
    dispatcher?: ReturnType<typeof createSsrfGuardedAgent>;
    timeoutMs?: number;
    abort?: AbortController;
    email?: WebhookEmail;
    slackApprovals?: boolean;
    approvalLinks?: ApprovalLinks;
    pendingGate?: PendingGateReader;
    teams?: { tokens: TeamsBotTokens; shutdown?: AbortSignal };
    post?: (req: WebhookPost) => Promise<{ status: number }>;
    now?: () => number;
    metrics?: { webhookAttempt(outcome: string): void; webhookEndpointDisabled(): void };
    /** Every transaction that settles a delivery rolls back after its callback returns. */
    rollbackSettles?: boolean;
    consoleUrl?: string;
  } = {},
): WebhookSender {
  const kdb = createDb(workerPool);
  const uow = createUnitOfWork(
    kdb,
    (ex) => ({
      webhookSends: createWebhookSendRepository(ex),
      secretReads: createSecretReader(ex),
    }),
    // As compose wires it: the sender's pass spans workspaces (REQ-714).
    { workspaceId: ALL_WORKSPACES },
  );
  const rollingBack: typeof uow = {
    transaction: (fn) =>
      uow.transaction(async (repos) => {
        const seen = { settles: false };
        const w = repos.webhookSends;
        const out = await fn({
          ...repos,
          webhookSends: {
            ...w,
            succeeded: (...a: Parameters<WebhookSendRepository['succeeded']>) => (
              (seen.settles = true),
              w.succeeded(...a)
            ),
            failed: (...a: Parameters<WebhookSendRepository['failed']>) => (
              (seen.settles = true),
              w.failed(...a)
            ),
            release: (...a: Parameters<WebhookSendRepository['release']>) => (
              (seen.settles = true),
              w.release(...a)
            ),
          },
        });
        if (seen.settles) throw new Error('settle rolled back');
        return out;
      }),
  };
  return createWebhookSender({
    uow: opts.rollbackSettles === true ? rollingBack : uow,
    ...(opts.metrics === undefined ? {} : { metrics: opts.metrics }),
    ...(opts.consoleUrl === undefined ? {} : { consoleUrl: opts.consoleUrl }),
    cipher: opts.cipher ?? createLocalSecretCipher(KEK),
    post:
      opts.post ??
      (async (req: WebhookPost) => {
        const res = await exchange(
          { method: 'POST', url: req.url, headers: req.headers, rawJson: req.body },
          {
            timeoutMs: opts.timeoutMs ?? 2_000,
            maxResponseBytes: 65_536,
            signal: (opts.abort ?? new AbortController()).signal,
            dispatcher: opts.dispatcher,
          },
        );
        return { status: res.status };
      }),
    signing: { signingKey, signedHeaders },
    ...(opts.email === undefined ? {} : { email: opts.email }),
    ...(opts.slackApprovals === undefined ? {} : { slackApprovals: opts.slackApprovals }),
    ...(opts.approvalLinks === undefined ? {} : { approvalLinks: opts.approvalLinks }),
    ...(opts.pendingGate === undefined ? {} : { pendingGate: opts.pendingGate }),
    ...(opts.teams === undefined ? {} : { teams: opts.teams }),
    owner: opts.owner ?? 'worker-a',
    log,
    random: () => 0.5,
    ...(opts.now === undefined ? {} : { now: opts.now }),
    ...(opts.abort === undefined ? {} : { stopping: () => opts.abort?.signal.aborted === true }),
  });
}

const TEAMS_URL = teamsBotUrl('https://smba.trafficmanager.net/emea/', '19:ops@thread.tacv2');

/** Runs `fn` with the test endpoint turned into a teams_bot endpoint, then turns it back. */
async function asTeamsBot(fn: () => Promise<void>, url = TEAMS_URL): Promise<void> {
  await db.pool.query(`UPDATE webhook_endpoints SET kind = 'teams_bot', url = $2 WHERE id = $1`, [
    ENDPOINT,
    url,
  ]);
  try {
    await fn();
  } finally {
    await db.pool.query(`UPDATE webhook_endpoints SET kind = 'standard', url = $2 WHERE id = $1`, [
      ENDPOINT,
      `${base}/hook?token=t`,
    ]);
  }
}

describe('webhook sender', () => {
  it('REQ-237: a due delivery is signed per Standard Webhooks, sent once and marked succeeded', async () => {
    const id = await delivery();
    expect(await sender().pass()).toBe(1);
    expect(received).toHaveLength(1);
    const got = received[0];
    if (got === undefined) throw new Error('nothing received');
    expect(got.headers['webhook-id']).toBe(id);
    expect(got.headers['content-type']).toBe('application/json');
    expect(JSON.parse(got.body)).toEqual({
      type: 'run.succeeded',
      data: { run_id: `run_${String(n)}` },
    });
    const ts = String(got.headers['webhook-timestamp']);
    expect(Math.abs(Number(ts) - Date.now() / 1_000)).toBeLessThan(30);
    const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
    const expected = createHmac('sha256', key).update(`${id}.${ts}.${got.body}`).digest('base64');
    expect(got.headers['webhook-signature']).toBe(`v1,${expected}`);
    expect(await row(id)).toMatchObject({
      state: 'succeeded',
      attempts: 1,
      last_status: 200,
      lease_owner: null,
    });
    expect((await row(id)).delivered_at).not.toBeNull();
    // Nothing is due any more.
    expect(await sender().pass()).toBe(0);
    expect(received).toHaveLength(1);
  });

  it('REQ-440: a slack or teams endpoint gets a chat message rendered from the event, still signed', async () => {
    const id = await delivery({}, 'run.waiting_approval');
    await db.pool.query(`UPDATE webhook_deliveries SET payload = $2 WHERE id = $1`, [
      id,
      {
        type: 'run.failed',
        data: {
          run_id: 'run_1',
          workflow_id: 'wf_<!channel>',
          to_status: 'failed',
          error_code: 'upstream_timeout',
          current_node_id: 'pay',
        },
      },
    ]);
    try {
      await db.pool.query(`UPDATE webhook_endpoints SET kind = 'slack' WHERE id = $1`, [ENDPOINT]);
      expect(await sender().pass()).toBe(1);
      await db.pool.query(
        `UPDATE webhook_deliveries SET state = 'pending', attempts = 0 WHERE id = $1`,
        [id],
      );
      await db.pool.query(`UPDATE webhook_endpoints SET kind = 'teams' WHERE id = $1`, [ENDPOINT]);
      expect(await sender().pass()).toBe(1);
    } finally {
      await db.pool.query(`UPDATE webhook_endpoints SET kind = 'standard' WHERE id = $1`, [
        ENDPOINT,
      ]);
    }
    const text = 'Run run_1 of workflow wf___channel_ failed at step pay (upstream_timeout).';
    const [slack, teams] = received;
    if (slack === undefined || teams === undefined) throw new Error('nothing received');
    expect(JSON.parse(slack.body)).toEqual({ text });
    // The signature covers the bytes sent, so a receiver can still verify a chat body.
    const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
    for (const got of [slack, teams]) {
      expect(got.headers['webhook-id']).toBe(id);
      const ts = String(got.headers['webhook-timestamp']);
      const mac = createHmac('sha256', key).update(`${id}.${ts}.${got.body}`).digest('base64');
      expect(got.headers['webhook-signature']).toBe(`v1,${mac}`);
    }
    expect(JSON.parse(teams.body)).toMatchObject({
      type: 'message',
      attachments: [
        {
          contentType: 'application/vnd.microsoft.card.adaptive',
          content: { type: 'AdaptiveCard', body: [{ type: 'TextBlock', text }] },
        },
      ],
    });
  });

  it('REQ-461: with Slack approvals on, a slack endpoint gets the pending approval with buttons, signed', async () => {
    const id = await delivery({}, 'run.waiting_approval');
    await db.pool.query(`UPDATE webhook_deliveries SET payload = $2 WHERE id = $1`, [
      id,
      {
        type: 'run.waiting_approval',
        data: {
          run_id: 'run_1',
          workflow_id: 'wf_pay',
          seq: 3,
          to_status: 'waiting_approval',
          error_code: null,
          current_node_id: 'gate',
        },
      },
    ]);
    const pendingGate: PendingGateReader = () =>
      Promise.resolve({ stepSeq: 2, openedAt: new Date() });
    try {
      await db.pool.query(`UPDATE webhook_endpoints SET kind = 'slack' WHERE id = $1`, [ENDPOINT]);
      expect(await sender({ slackApprovals: true, pendingGate }).pass()).toBe(1);
    } finally {
      await db.pool.query(`UPDATE webhook_endpoints SET kind = 'standard' WHERE id = $1`, [
        ENDPOINT,
      ]);
    }
    const got = received.at(-1);
    if (got === undefined) throw new Error('nothing received');
    const value = JSON.stringify({ r: 'run_1', n: 'gate', s: 2 });
    expect(JSON.parse(got.body)).toMatchObject({
      text: 'Run run_1 of workflow wf_pay is waiting for approval at step gate.',
      blocks: [
        { type: 'section' },
        { type: 'input', element: { action_id: 'relay_reason' } },
        {
          type: 'actions',
          elements: [
            { action_id: 'relay_approve', value },
            { action_id: 'relay_reject', value },
          ],
        },
      ],
    });
    const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
    const ts = String(got.headers['webhook-timestamp']);
    const mac = createHmac('sha256', key).update(`${id}.${ts}.${got.body}`).digest('base64');
    expect(got.headers['webhook-signature']).toBe(`v1,${mac}`);
  });

  it('REQ-463: an email channel sends the event line through the worker transport, keyed on the delivery id', async () => {
    const sent: { message: EmailMessage; options: Omit<EmailSendOptions, 'signal'> }[] = [];
    const email: WebhookEmail = {
      transport: {
        name: 'fake',
        send: (message, options) => {
          sent.push({
            message,
            options: { idempotencyKey: options.idempotencyKey, credential: options.credential },
          });
          return Promise.resolve({ messageId: 'em_1', status: 200, replayed: false });
        },
      },
      from: 'relay@example.com',
      credential: 're_test_only',
      allowedDomains: [],
      timeoutMs: 2_000,
      templates: TEMPLATES,
    };
    const id = await delivery({}, 'run.failed');
    await db.pool.query(`UPDATE webhook_deliveries SET payload = $2 WHERE id = $1`, [
      id,
      {
        type: 'run.failed',
        data: { run_id: 'run_9', workflow_id: 'wf_pay', to_status: 'failed', error_code: 'boom' },
      },
    ]);
    await db.pool.query(
      `UPDATE webhook_endpoints SET kind = 'email', url = 'mailto:ops@example.com' WHERE id = $1`,
      [ENDPOINT],
    );
    try {
      expect(await sender({ email }).pass()).toBe(1);
    } finally {
      await db.pool.query(
        `UPDATE webhook_endpoints SET kind = 'standard', url = $2 WHERE id = $1`,
        [ENDPOINT, `${base}/hook?token=t`],
      );
    }
    const line = 'Run run_9 of workflow wf_pay failed (boom).';
    const html = sent[0]?.message.html ?? '';
    expect(html).toContain('class="rl-text"');
    expect(html).toContain(line);
    expect(sent).toEqual([
      {
        message: {
          from: 'relay@example.com',
          to: 'ops@example.com',
          subject: `Relay: ${line}`,
          // REQ-728: the line, then the footer; with no console URL there is no settings link.
          text: `${line}\n\nSent by Relay.\nYou got this email because this address is a notification channel of a Relay workspace.`,
          html,
        },
        options: {
          idempotencyKey: emailKey({ id, redeliveries: 0 }, 'ops@example.com'),
          credential: 're_test_only',
        },
      },
    ]);
    expect(received).toHaveLength(0);
    expect(await row(id)).toMatchObject({ state: 'succeeded', attempts: 1, last_status: 200 });
  });

  it('REQ-464: with a console URL and email approvals off, a run email still links to its run and the channel settings', async () => {
    const sent: EmailMessage[] = [];
    const email: WebhookEmail = {
      transport: {
        name: 'fake',
        send: (message) => {
          sent.push(message);
          return Promise.resolve({ messageId: 'em_7', status: 200, replayed: false });
        },
      },
      from: 'relay@example.com',
      credential: 're_test_only',
      allowedDomains: [],
      timeoutMs: 2_000,
      templates: TEMPLATES,
    };
    const id = await delivery();
    await db.pool.query(`UPDATE webhook_deliveries SET payload = $2 WHERE id = $1`, [
      id,
      {
        type: 'run.succeeded',
        timestamp: '2026-12-05T00:00:00.000Z',
        data: { run_id: 'run_7', workflow_id: 'wf_pay', to_status: 'succeeded' },
      },
    ]);
    await db.pool.query(
      `UPDATE webhook_endpoints SET kind = 'email', url = 'mailto:ops@example.com' WHERE id = $1`,
      [ENDPOINT],
    );
    try {
      expect(await sender({ email, consoleUrl: 'https://relay.example.com' }).pass()).toBe(1);
    } finally {
      await db.pool.query(
        `UPDATE webhook_endpoints SET kind = 'standard', url = $2 WHERE id = $1`,
        [ENDPOINT, `${base}/hook?token=t`],
      );
    }
    expect(sent[0]?.text).toContain('https://relay.example.com/console/#/runs/run_7');
    expect(sent[0]?.html).toContain(
      'https://relay.example.com/console/#/settings/outbound-webhooks',
    );
  });

  it('REQ-728: a failed run email reads its start, duration, attempts as the worker role; a gone run is a failed attempt', async () => {
    const sent: EmailMessage[] = [];
    const email: WebhookEmail = {
      transport: {
        name: 'fake',
        send: (message) => {
          sent.push(message);
          return Promise.resolve({ messageId: 'em_5', status: 200, replayed: false });
        },
      },
      from: 'relay@example.com',
      credential: 're_test_only',
      allowedDomains: [],
      timeoutMs: 2_000,
      templates: TEMPLATES,
    };
    const approvalLinks: ApprovalLinks = {
      publicUrl: 'https://relay.example.com',
      ttlSeconds: 3_600,
      sign: () => 'unused',
      pendingGate: () => Promise.resolve(null),
    };
    const runId = `run_${randomBytes(6).toString('hex')}`;
    await realRun(runId);
    await db.pool.query(
      `UPDATE runs SET status = 'failed', current_node_id = 'charge',
         started_at = '2026-12-04T23:57:55Z', finished_at = '2026-12-05T00:00:00Z' WHERE id = $1`,
      [runId],
    );
    // Two steps at the node: the email counts the latest one's attempts.
    for (const [seq, attempt] of [
      [1, 1],
      [2, 3],
    ])
      await db.pool.query(
        `INSERT INTO steps (run_id, step_seq, node_id, node_type, status, attempt, idempotency_key)
         VALUES ($1, $2::int, 'charge', 'http_request', 'failed', $3, $1 || ':' || $2::text)`,
        [runId, seq, attempt],
      );
    const failed = async (run: string) => {
      const id = await delivery({}, 'run.failed');
      await db.pool.query(`UPDATE webhook_deliveries SET payload = $2 WHERE id = $1`, [
        id,
        {
          type: 'run.failed',
          timestamp: '2026-12-05T00:00:00.000Z',
          data: {
            run_id: run,
            workflow_id: 'wf_pay',
            to_status: 'failed',
            current_node_id: 'charge',
          },
        },
      ]);
      return id;
    };
    await db.pool.query(
      `UPDATE webhook_endpoints SET kind = 'email', url = 'mailto:ops@example.com' WHERE id = $1`,
      [ENDPOINT],
    );
    let gone: string | undefined;
    try {
      const ok = await failed(runId);
      expect(await sender({ email, approvalLinks }).pass()).toBe(1);
      expect(await row(ok)).toMatchObject({ state: 'succeeded' });
      expect(sent[0]?.text).toContain(
        'Started: Dec 4, 2026, 23:57 UTC\nDuration: 2m 05s\nAttempts: 3',
      );
      await db.pool.query(`UPDATE webhook_deliveries SET state = 'dead' WHERE id = $1`, [ok]);
      gone = await failed('run_never_written');
      expect(await sender({ email, approvalLinks }).pass()).toBe(1);
      expect(sent).toHaveLength(1);
      expect(await row(gone)).toMatchObject({
        state: 'pending',
        attempts: 1,
        last_error: 'run_details_unavailable: the run is gone',
      });
    } finally {
      if (gone !== undefined)
        await db.pool.query(`UPDATE webhook_deliveries SET state = 'dead' WHERE id = $1`, [gone]);
      await db.pool.query(
        `UPDATE webhook_endpoints SET kind = 'standard', url = $2 WHERE id = $1`,
        [ENDPOINT, `${base}/hook?token=t`],
      );
    }
  });

  it('REQ-728: run facts are not read across workspaces', async () => {
    const sent: EmailMessage[] = [];
    const email: WebhookEmail = {
      transport: {
        name: 'fake',
        send: (message) => {
          sent.push(message);
          return Promise.resolve({ messageId: 'em_x', status: 200, replayed: false });
        },
      },
      from: 'relay@example.com',
      credential: 're_test_only',
      allowedDomains: [],
      timeoutMs: 2_000,
      templates: TEMPLATES,
    };
    const approvalLinks: ApprovalLinks = {
      publicUrl: 'https://relay.example.com',
      ttlSeconds: 3_600,
      sign: () => 'unused',
      pendingGate: () => Promise.resolve(null),
    };
    // A second workspace with its own published workflow and a failed run in it.
    const otherWs = `ws_other_${suffix}`;
    await db.pool.query(
      `INSERT INTO workspaces (id, org_id, name) VALUES ($1, 'org_default', 'Other')`,
      [otherWs],
    );
    const otherWf = await insertWorkflow(db.pool, { workspaceId: otherWs, status: 'published' });
    const otherRun = `run_${randomBytes(6).toString('hex')}`;
    await db.pool.query(
      `INSERT INTO runs (id, workflow_id, workspace_id, definition_snapshot, status, trigger_type, input, trace_id, finished_at)
       SELECT $1, w.id, $4, w.definition, 'failed', 'manual', '{}'::jsonb, $3, now() FROM workflows w WHERE w.id = $2`,
      [otherRun, otherWf, randomBytes(16).toString('hex'), otherWs],
    );
    // The delivery belongs to WS (its endpoint), but it names the run in the other workspace.
    const id = await delivery({}, 'run.failed');
    await db.pool.query(`UPDATE webhook_deliveries SET payload = $2 WHERE id = $1`, [
      id,
      {
        type: 'run.failed',
        timestamp: '2026-12-05T00:00:00.000Z',
        data: {
          run_id: otherRun,
          workflow_id: 'wf_pay',
          to_status: 'failed',
          current_node_id: 'charge',
        },
      },
    ]);
    await db.pool.query(
      `UPDATE webhook_endpoints SET kind = 'email', url = 'mailto:ops@example.com' WHERE id = $1`,
      [ENDPOINT],
    );
    try {
      expect(await sender({ email, approvalLinks }).pass()).toBe(1);
      expect(sent).toHaveLength(0);
      expect(await row(id)).toMatchObject({
        state: 'pending',
        attempts: 1,
        last_error: 'run_details_unavailable: the run is gone',
      });
    } finally {
      await db.pool.query(`UPDATE webhook_deliveries SET state = 'dead' WHERE id = $1`, [id]);
      await db.pool.query(
        `UPDATE webhook_endpoints SET kind = 'standard', url = $2 WHERE id = $1`,
        [ENDPOINT, `${base}/hook?token=t`],
      );
    }
  });

  it('REQ-464: a pending approval email carries signed Approve and Reject links for its address and step; a decided gate gets none', async () => {
    const LINK_SECRET = 'approval-link-secret-for-worker-tests-0123';
    const sent: EmailMessage[] = [];
    const email: WebhookEmail = {
      transport: {
        name: 'fake',
        send: (message) => {
          sent.push(message);
          return Promise.resolve({ messageId: 'em_1', status: 200, replayed: false });
        },
      },
      from: 'relay@example.com',
      credential: 're_test_only',
      allowedDomains: [],
      timeoutMs: 2_000,
      templates: TEMPLATES,
    };
    let pendingStep: number | null = 4;
    const asked: string[] = [];
    const approvalLinks: ApprovalLinks = {
      publicUrl: 'https://relay.example.com',
      ttlSeconds: 3_600,
      sign: (claims) => signApprovalLink(LINK_SECRET, claims),
      pendingGate: (workspaceId, runId, nodeId) => {
        asked.push(`${workspaceId}/${runId}/${nodeId}`);
        return Promise.resolve(
          pendingStep === null ? null : { stepSeq: pendingStep, openedAt: new Date() },
        );
      },
    };
    const waiting = async () => {
      const id = await delivery({}, 'run.waiting_approval');
      await db.pool.query(`UPDATE webhook_deliveries SET payload = $2 WHERE id = $1`, [
        id,
        {
          type: 'run.waiting_approval',
          timestamp: '2026-12-05T00:00:00.000Z',
          data: {
            run_id: 'run_7',
            workflow_id: 'wf_pay',
            seq: 2,
            to_status: 'waiting_approval',
            current_node_id: 'gate',
          },
        },
      ]);
      return id;
    };
    await realRun('run_7', { amount: 120 });
    await db.pool.query(
      `UPDATE webhook_endpoints SET kind = 'email', url = 'mailto:Ops@Example.com' WHERE id = $1`,
      [ENDPOINT],
    );
    try {
      await waiting();
      expect(await sender({ email, approvalLinks }).pass()).toBe(1);
      pendingStep = null;
      await waiting();
      expect(await sender({ email, approvalLinks }).pass()).toBe(1);
    } finally {
      await db.pool.query(
        `UPDATE webhook_endpoints SET kind = 'standard', url = $2 WHERE id = $1`,
        [ENDPOINT, `${base}/hook?token=t`],
      );
    }
    expect(asked).toEqual([`${WS}/run_7/gate`, `${WS}/run_7/gate`]);
    const [withLinks, without] = sent;
    const line = 'Run run_7 of workflow wf_pay is waiting for approval at step gate.';
    // REQ-728: a gate decided before the send is a plain run email: details and View run, no links.
    expect(without?.text.split('\n')[0]).toBe(line);
    expect(without?.text).toContain('Step: gate');
    expect(without?.text).not.toContain('approvals/confirm');
    const text = withLinks?.text ?? '';
    expect(text.startsWith(line)).toBe(true);
    expect(text).toContain('opening it alone decides nothing');
    expect(text).toContain('Input: amount: 120');
    const tokens = [...text.matchAll(/\/console\/#\/approvals\/confirm\?t=([\w.-]+)/g)].map(
      (m) => m[1] ?? '',
    );
    expect(tokens).toHaveLength(2);
    const now = Math.floor(Date.now() / 1_000);
    const claims = tokens.map((t) => verifyApprovalLink(LINK_SECRET, t, now));
    expect(claims.map((c) => c.ok)).toEqual([true, true]);
    const [approve, reject] = claims.map((c) => (c.ok ? c.claims : null));
    expect(approve).toMatchObject({
      runId: 'run_7',
      nodeId: 'gate',
      stepSeq: 4,
      decision: 'approve',
      email: 'ops@example.com',
    });
    expect(reject).toMatchObject({ decision: 'reject', stepSeq: 4 });
    // The html part's buttons carry the same signed links and the run, on the console URL.
    const hrefs = [...(withLinks?.html ?? '').matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
    expect(hrefs).toEqual([
      ...tokens.map((t) => `https://relay.example.com/console/#/approvals/confirm?t=${t}`),
      'https://relay.example.com/console/#/runs/run_7',
      'https://relay.example.com/console/#/settings/outbound-webhooks',
    ]);
    expect(without?.html).not.toContain('approvals/confirm');
  });

  it('REQ-728: an approval email whose template fails to render is a failed attempt that backs off, not a crash', async () => {
    const LINK_SECRET = 'approval-link-secret-for-worker-tests-0123';
    let sent = 0;
    // A placeholder the code never fills, so the render throws.
    const broken = {
      files: {
        ...TEMPLATES.files,
        'notification-approval.html': `${TEMPLATES.files['notification-approval.html'] ?? ''}{{not_supplied}}`,
      },
      brand: TEMPLATES.brand,
    };
    const email: WebhookEmail = {
      transport: {
        name: 'fake',
        send: () => {
          sent += 1;
          return Promise.resolve({ messageId: 'em_4', status: 200, replayed: false });
        },
      },
      from: 'relay@example.com',
      credential: 're_test_only',
      allowedDomains: [],
      timeoutMs: 2_000,
      templates: broken,
    };
    const openedAt = new Date(Date.now() - 60_000);
    const approvalLinks: ApprovalLinks = {
      publicUrl: 'https://relay.example.com',
      ttlSeconds: 3_600,
      sign: (claims) => signApprovalLink(LINK_SECRET, claims),
      pendingGate: () => Promise.resolve({ stepSeq: 2, openedAt }),
    };
    await db.pool.query(
      `UPDATE webhook_endpoints SET kind = 'email', url = 'mailto:ops@example.com' WHERE id = $1`,
      [ENDPOINT],
    );
    await realRun('run_9');
    const id = await delivery({}, 'run.waiting_approval');
    await db.pool.query(`UPDATE webhook_deliveries SET payload = $2 WHERE id = $1`, [
      id,
      {
        type: 'run.waiting_approval',
        timestamp: '2026-12-05T00:00:00.000Z',
        data: {
          run_id: 'run_9',
          seq: 2,
          to_status: 'waiting_approval',
          current_node_id: 'gate',
        },
      },
    ]);
    expect(await sender({ email, approvalLinks }).pass()).toBe(1);
    expect(sent).toBe(0);
    const after = await row(id);
    expect(after).toMatchObject({ state: 'pending', attempts: 1 });
    expect(after.last_error).toMatch(/^template_failed: /);
  });

  it('REQ-464: every retry of an approval email sends the same links; a failed gate read is a failed attempt and an expired gate gets no links', async () => {
    const LINK_SECRET = 'approval-link-secret-for-worker-tests-0123';
    const bodies: string[] = [];
    let fail = true;
    const email: WebhookEmail = {
      transport: {
        name: 'fake',
        send: (message) => {
          bodies.push(message.text);
          return fail
            ? Promise.reject(new UpstreamError('upstream_timeout', 'transient', 'lost answer'))
            : Promise.resolve({ messageId: 'em_3', status: 200, replayed: false });
        },
      },
      from: 'relay@example.com',
      credential: 're_test_only',
      allowedDomains: [],
      timeoutMs: 2_000,
      templates: TEMPLATES,
    };
    const openedAt = new Date(Date.now() - 60_000);
    let gate: () => Promise<{ stepSeq: number; openedAt: Date } | null> = () =>
      Promise.resolve({ stepSeq: 2, openedAt });
    const approvalLinks: ApprovalLinks = {
      publicUrl: 'https://relay.example.com',
      ttlSeconds: 3_600,
      sign: (claims) => signApprovalLink(LINK_SECRET, claims),
      pendingGate: () => gate(),
    };
    await db.pool.query(
      `UPDATE webhook_endpoints SET kind = 'email', url = 'mailto:ops@example.com' WHERE id = $1`,
      [ENDPOINT],
    );
    await realRun('run_8');
    try {
      const id = await delivery({}, 'run.waiting_approval');
      await db.pool.query(`UPDATE webhook_deliveries SET payload = $2 WHERE id = $1`, [
        id,
        {
          type: 'run.waiting_approval',
          timestamp: '2026-12-05T00:00:00.000Z',
          data: {
            run_id: 'run_8',
            seq: 2,
            to_status: 'waiting_approval',
            current_node_id: 'gate',
          },
        },
      ]);
      const due = () =>
        db.pool.query(`UPDATE webhook_deliveries SET next_attempt_at = now() WHERE id = $1`, [id]);
      expect(await sender({ email, approvalLinks }).pass()).toBe(1);
      await due();
      // The retry runs later, so a clock-based expiry would sign different tokens here.
      await new Promise((resolve) => setTimeout(resolve, 1_100));
      expect(await sender({ email, approvalLinks }).pass()).toBe(1);
      expect(bodies).toHaveLength(2);
      expect(bodies[1]).toBe(bodies[0]);
      expect(bodies[0]).toContain(
        'Approve: https://relay.example.com/console/#/approvals/confirm?t=',
      );

      await due();
      gate = () => Promise.reject(new Error('statement timeout'));
      expect(await sender({ email, approvalLinks }).pass()).toBe(1);
      expect(bodies).toHaveLength(2);
      expect(await row(id)).toMatchObject({
        state: 'pending',
        attempts: 3,
        last_error: 'approval_links_unavailable: gate read failed',
      });

      // A retry keeps sending links once they have expired, so its body matches the attempt the
      // provider may already hold; a fresh redelivery of a gate that old sends none.
      await due();
      gate = () => Promise.resolve({ stepSeq: 2, openedAt: new Date(Date.now() - 7_200_000) });
      expect(await sender({ email, approvalLinks }).pass()).toBe(1);
      expect(bodies[2]).toContain(
        'Approve: https://relay.example.com/console/#/approvals/confirm?t=',
      );

      fail = false;
      await db.pool.query(
        `UPDATE webhook_deliveries SET state = 'pending', attempts = 0, next_attempt_at = now(),
           redeliveries = redeliveries + 1 WHERE id = $1`,
        [id],
      );
      expect(await sender({ email, approvalLinks }).pass()).toBe(1);
      expect(bodies[3]?.split('\n')[0]).toBe(
        'Run run_8 of workflow unknown is waiting for approval at step gate.',
      );
      expect(bodies[3]).not.toContain('approvals/confirm');
    } finally {
      await db.pool.query(
        `UPDATE webhook_endpoints SET kind = 'standard', url = $2 WHERE id = $1`,
        [ENDPOINT, `${base}/hook?token=t`],
      );
    }
  });

  it('REQ-463: a redelivered or readdressed email gets a new key, and a retry keeps it', async () => {
    const keys: string[] = [];
    let fail = true;
    const email: WebhookEmail = {
      transport: {
        name: 'resend',
        send: (_message, options) => {
          keys.push(options.idempotencyKey);
          return fail
            ? Promise.reject(new UpstreamError('upstream_timeout', 'transient', 'lost answer'))
            : Promise.resolve({ messageId: 'em_2', status: 200, replayed: false });
        },
      },
      from: 'relay@example.com',
      credential: null,
      allowedDomains: [],
      timeoutMs: 2_000,
      templates: TEMPLATES,
    };
    await db.pool.query(
      `UPDATE webhook_endpoints SET kind = 'email', url = 'mailto:ops@example.com' WHERE id = $1`,
      [ENDPOINT],
    );
    try {
      const id = await delivery();
      // Resend with no channel credential says which setting is missing, and sends nothing.
      expect(await sender({ email }).pass()).toBe(1);
      expect((await row(id)).last_error).toMatch(/RELAY_EMAIL_CHANNEL_CREDENTIAL/);
      expect(keys).toEqual([]);
      const keyed = { ...email, credential: 're_test_only' };
      const due = () =>
        db.pool.query(`UPDATE webhook_deliveries SET next_attempt_at = now() WHERE id = $1`, [id]);
      await due();
      expect(await sender({ email: keyed }).pass()).toBe(1);
      await due();
      fail = false;
      expect(await sender({ email: keyed }).pass()).toBe(1);
      await db.pool.query(
        `UPDATE webhook_deliveries SET state = 'pending', attempts = 0, next_attempt_at = now(),
           redeliveries = redeliveries + 1 WHERE id = $1`,
        [id],
      );
      expect(await sender({ email: keyed }).pass()).toBe(1);
      await db.pool.query(
        `UPDATE webhook_endpoints SET url = 'mailto:oncall@example.com' WHERE id = $1`,
        [ENDPOINT],
      );
      await db.pool.query(
        `UPDATE webhook_deliveries SET state = 'pending', next_attempt_at = now() WHERE id = $1`,
        [id],
      );
      expect(await sender({ email: keyed }).pass()).toBe(1);
      const [first, retry, redelivered, readdressed] = keys;
      expect(retry).toBe(first);
      expect(new Set([first, redelivered, readdressed]).size).toBe(3);
      expect(keys).toEqual([
        emailKey({ id, redeliveries: 0 }, 'ops@example.com'),
        emailKey({ id, redeliveries: 0 }, 'ops@example.com'),
        emailKey({ id, redeliveries: 1 }, 'ops@example.com'),
        emailKey({ id, redeliveries: 1 }, 'oncall@example.com'),
      ]);
    } finally {
      await db.pool.query(
        `UPDATE webhook_endpoints SET kind = 'standard', url = $2 WHERE id = $1`,
        [ENDPOINT, `${base}/hook?token=t`],
      );
    }
    expect(received).toHaveLength(0);
  });

  it('REQ-463: shutdown gives an email send back uncounted, and a key that cannot open does not hold email back', async () => {
    const hanging: WebhookEmail = {
      transport: {
        name: 'smtp',
        send: (_message, { signal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => {
              reject(new UpstreamError('upstream_timeout', 'transient', 'cut short'));
            });
          }),
      },
      from: 'relay@example.com',
      credential: null,
      allowedDomains: [],
      timeoutMs: 5_000,
      templates: TEMPLATES,
    };
    const real = createLocalSecretCipher(KEK);
    const down: SecretCipher = {
      currentKekId: real.currentKekId,
      newKey: (ws) => real.newKey(ws),
      unwrap: () => Promise.reject(new SecretsUnavailableError('key service down')),
      rewrap: (ws, k) => real.rewrap(ws, k),
      seal: (k, ref, v) => real.seal(k, ref, v),
      open: (k, ref, sealed) => real.open(k, ref, sealed),
    };
    await db.pool.query(
      `UPDATE webhook_endpoints SET kind = 'email', url = 'mailto:ops@example.com' WHERE id = $1`,
      [ENDPOINT],
    );
    try {
      const cut = await delivery();
      const abort = new AbortController();
      const pass = sender({ abort, email: { ...hanging, shutdown: abort.signal } }).pass();
      setTimeout(() => {
        abort.abort();
      }, 200);
      const started = Date.now();
      await pass;
      expect(Date.now() - started).toBeLessThan(3_000);
      expect(await row(cut)).toMatchObject({ state: 'pending', attempts: 0, lease_owner: null });
      await db.pool.query(`UPDATE webhook_deliveries SET state = 'dead' WHERE id = $1`, [cut]);

      const sent = await delivery();
      const ok: WebhookEmail = {
        ...hanging,
        transport: {
          name: 'smtp',
          send: () => Promise.resolve({ messageId: 'em_3', status: 250, replayed: false }),
        },
      };
      expect(await sender({ cipher: down, email: ok }).pass()).toBe(1);
      expect(await row(sent)).toMatchObject({ state: 'succeeded', last_status: 250 });
    } finally {
      await db.pool.query(
        `UPDATE webhook_endpoints SET kind = 'standard', url = $2 WHERE id = $1`,
        [ENDPOINT, `${base}/hook?token=t`],
      );
    }
  });

  it('REQ-463: an email whose preparation used up the delivery lease is given back unsent; the send gets only what is left', async () => {
    const sends: AbortSignal[] = [];
    const ok: WebhookEmail = {
      transport: {
        name: 'smtp',
        send: (_message, { signal }) => {
          sends.push(signal);
          return Promise.resolve({ messageId: 'em_l', status: 250, replayed: false });
        },
      },
      from: 'relay@example.com',
      credential: null,
      allowedDomains: [],
      timeoutMs: 50_000,
      templates: TEMPLATES,
    };
    /** A clock that jumps `ms` once the claim has read it. */
    const after = (ms: number) => {
      let reads = 0;
      return () => Date.now() + (reads++ === 0 ? 0 : ms);
    };
    await db.pool.query(
      `UPDATE webhook_endpoints SET kind = 'email', url = 'mailto:ops@example.com' WHERE id = $1`,
      [ENDPOINT],
    );
    try {
      const late = await delivery();
      expect(await sender({ email: ok, now: after(55_000) }).pass()).toBe(1);
      expect(sends).toHaveLength(0);
      expect(await row(late)).toMatchObject({ state: 'pending', attempts: 0, lease_owner: null });
      await db.pool.query(`UPDATE webhook_deliveries SET state = 'dead' WHERE id = $1`, [late]);

      // 47 s gone: the send may run the 3 s left before the margin, not its own 50 s cap.
      const tight = await delivery();
      const hang: WebhookEmail = {
        ...ok,
        transport: {
          name: 'smtp',
          send: (_message, { signal }) =>
            new Promise((_resolve, reject) => {
              sends.push(signal);
              signal.addEventListener('abort', () => {
                reject(new UpstreamError('upstream_timeout', 'transient', 'cut short'));
              });
            }),
        },
      };
      const started = Date.now();
      expect(await sender({ email: hang, now: after(47_000) }).pass()).toBe(1);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(sends).toHaveLength(1);
      expect(await row(tight)).toMatchObject({ attempts: 1, lease_owner: null });
      await db.pool.query(`UPDATE webhook_deliveries SET state = 'dead' WHERE id = $1`, [tight]);
    } finally {
      await db.pool.query(
        `UPDATE webhook_endpoints SET kind = 'standard', url = $2 WHERE id = $1`,
        [ENDPOINT, `${base}/hook?token=t`],
      );
    }
  });

  it('REQ-463: an email delivery with no transport, a refused domain or a transport error fails and is retried', async () => {
    const failing = (error: Error): WebhookEmail => ({
      transport: {
        name: 'fake',
        send: () => Promise.reject(error),
      },
      from: 'relay@example.com',
      credential: null,
      allowedDomains: [],
      timeoutMs: 2_000,
      templates: TEMPLATES,
    });
    const cases: [WebhookEmail | undefined, RegExp][] = [
      [undefined, /^email_unavailable/],
      [
        { ...failing(new Error('unused')), allowedDomains: ['corp.example'] },
        /^recipient_not_allowed/,
      ],
      [
        failing(new UpstreamError('upstream_timeout', 'transient', 'smtp timed out')),
        /^upstream_timeout: smtp timed out/,
      ],
    ];
    await db.pool.query(
      `UPDATE webhook_endpoints SET kind = 'email', url = 'mailto:ops@example.com' WHERE id = $1`,
      [ENDPOINT],
    );
    try {
      for (const [email, error] of cases) {
        const id = await delivery();
        expect(await sender(email === undefined ? {} : { email }).pass()).toBe(1);
        const r = await row(id);
        expect(r).toMatchObject({ state: 'pending', attempts: 1, last_status: null });
        expect(r.last_error).toMatch(error);
        await db.pool.query(`UPDATE webhook_deliveries SET state = 'dead' WHERE id = $1`, [id]);
      }
    } finally {
      await db.pool.query(
        `UPDATE webhook_endpoints SET kind = 'standard', url = $2 WHERE id = $1`,
        [ENDPOINT, `${base}/hook?token=t`],
      );
    }
    expect(received).toHaveLength(0);
  });

  it("REQ-462: a teams_bot endpoint gets the bot's approval card with its app token, unsigned", async () => {
    const id = await delivery({}, 'run.waiting_approval');
    await db.pool.query(`UPDATE webhook_deliveries SET payload = $2 WHERE id = $1`, [
      id,
      {
        type: 'run.waiting_approval',
        data: {
          run_id: 'run_1',
          workflow_id: 'wf_pay',
          seq: 3,
          to_status: 'waiting_approval',
          error_code: null,
          current_node_id: 'gate',
        },
      },
    ]);
    const posted: WebhookPost[] = [];
    const dropped: string[] = [];
    const tokens: TeamsBotTokens = {
      get: () => Promise.resolve('bot-token-1'),
      drop: (t) => {
        dropped.push(t);
      },
    };
    await asTeamsBot(async () => {
      expect(
        await sender({
          teams: { tokens },
          pendingGate: () => Promise.resolve({ stepSeq: 2, openedAt: new Date() }),
          post: (req) => {
            posted.push(req);
            return Promise.resolve({ status: 201 });
          },
        }).pass(),
      ).toBe(1);
    });
    expect(await row(id)).toMatchObject({ state: 'succeeded', last_status: 201 });
    const got = posted[0];
    if (got === undefined) throw new Error('nothing posted');
    expect(got.url).toBe(TEAMS_URL);
    expect(got.headers).toEqual({
      authorization: 'Bearer bot-token-1',
      'user-agent': 'Relay-Webhooks/1',
    });
    expect(JSON.parse(got.body)).toMatchObject({
      type: 'message',
      attachments: [
        {
          content: {
            actions: [
              {
                type: 'Action.Execute',
                verb: 'relay.approve',
                data: { r: 'run_1', n: 'gate', s: 2 },
              },
              {
                type: 'Action.Execute',
                verb: 'relay.reject',
                data: { r: 'run_1', n: 'gate', s: 2 },
              },
            ],
          },
        },
      ],
    });
    expect(dropped).toEqual([]);
    expect(received).toHaveLength(0);
  });

  it('REQ-461: chat buttons and email links on a waiting-approval notice name the gate visit its event parked the run at, and a notice for an earlier visit gets none', async () => {
    const LINK_SECRET = 'approval-link-secret-for-worker-tests-0123';
    const runId = `run_${randomBytes(6).toString('hex')}`;
    await realRun(runId);
    const eventSeq = async () =>
      (
        await db.pool.query<{ event_seq: number }>('SELECT event_seq FROM runs WHERE id = $1', [
          runId,
        ])
      ).rows[0]?.event_seq ?? 0;
    const park = async (stepSeq: number) => {
      await db.pool.query(`UPDATE runs SET status = 'running' WHERE id = $1`, [runId]);
      await db.pool.query(
        `INSERT INTO steps (run_id, step_seq, node_id, node_type, status, attempt, idempotency_key)
         VALUES ($1, $2::int, 'gate', 'approval', 'waiting', 1, $1 || ':' || $2::text)`,
        [runId, stepSeq],
      );
      await db.pool.query(
        `INSERT INTO approvals (id, run_id, node_id, step_seq, message)
         VALUES ('apr_' || $1 || '_' || $2::text, $1, 'gate', $2::int, 'Pay?')`,
        [runId, stepSeq],
      );
      await db.pool.query(
        `UPDATE runs SET status = 'waiting_approval', current_node_id = 'gate' WHERE id = $1`,
        [runId],
      );
      return eventSeq();
    };
    // The first visit is decided in the console, then the run loops back to the same gate.
    const first = await park(1);
    await db.pool.query(
      `UPDATE approvals SET status = 'approved', decided_by = 'ana', decided_at = now()
        WHERE run_id = $1 AND step_seq = 1`,
      [runId],
    );
    await db.pool.query(
      `UPDATE steps SET status = 'succeeded' WHERE run_id = $1 AND step_seq = 1`,
      [runId],
    );
    const second = await park(3);
    const notice = async (seq: number) => {
      const id = await delivery({}, 'run.waiting_approval');
      await db.pool.query(`UPDATE webhook_deliveries SET payload = $2 WHERE id = $1`, [
        id,
        {
          type: 'run.waiting_approval',
          timestamp: '2026-12-05T00:00:00.000Z',
          data: {
            run_id: runId,
            workflow_id: 'wf_pay',
            seq,
            to_status: 'waiting_approval',
            current_node_id: 'gate',
          },
        },
      ]);
    };
    // As compose reads it: in the delivery's workspace, as the worker role.
    const pendingGate: PendingGateReader = async (workspaceId, run, node, seq) => {
      const uow = createUnitOfWork(
        createDb(workerPool),
        (ex) => ({ approvals: createApprovalRepository(ex, { workspaceId }) }),
        { workspaceId },
      );
      const read = await uow.transaction(async ({ approvals }) => ({
        ok: true,
        gate: await approvals.pendingGateAt(run, node, seq),
      }));
      return read.gate;
    };
    const sentChat = async (): Promise<string[]> => {
      const bodies: string[] = [];
      for (const seq of [first, second]) {
        await notice(seq);
        expect(
          await sender({
            slackApprovals: true,
            pendingGate,
            teams: { tokens: { get: () => Promise.resolve('t'), drop: () => undefined } },
            post: (req) => {
              bodies.push(req.body);
              return Promise.resolve({ status: 200 });
            },
          }).pass(),
        ).toBe(1);
      }
      return bodies;
    };
    try {
      await db.pool.query(`UPDATE webhook_endpoints SET kind = 'slack' WHERE id = $1`, [ENDPOINT]);
      const [oldSlack, newSlack] = await sentChat();
      expect(oldSlack).not.toContain('relay_approve');
      expect(newSlack).toContain(JSON.stringify(JSON.stringify({ r: runId, n: 'gate', s: 3 })));
    } finally {
      await db.pool.query(`UPDATE webhook_endpoints SET kind = 'standard' WHERE id = $1`, [
        ENDPOINT,
      ]);
    }
    await asTeamsBot(async () => {
      const [oldCard, newCard] = await sentChat();
      expect(oldCard).not.toContain('relay.approve');
      expect(newCard).toContain('"s":3');
    });
    const mails: EmailMessage[] = [];
    const email: WebhookEmail = {
      transport: {
        name: 'fake',
        send: (message) => {
          mails.push(message);
          return Promise.resolve({ messageId: 'em_v', status: 200, replayed: false });
        },
      },
      from: 'relay@example.com',
      credential: 're_test_only',
      allowedDomains: [],
      timeoutMs: 2_000,
      templates: TEMPLATES,
    };
    const approvalLinks: ApprovalLinks = {
      publicUrl: 'https://relay.example.com',
      ttlSeconds: 3_600,
      sign: (claims) => signApprovalLink(LINK_SECRET, claims),
      pendingGate,
    };
    await db.pool.query(
      `UPDATE webhook_endpoints SET kind = 'email', url = 'mailto:ops@example.com' WHERE id = $1`,
      [ENDPOINT],
    );
    try {
      for (const seq of [first, second]) {
        await notice(seq);
        expect(await sender({ email, approvalLinks }).pass()).toBe(1);
      }
    } finally {
      await db.pool.query(
        `UPDATE webhook_endpoints SET kind = 'standard', url = $2 WHERE id = $1`,
        [ENDPOINT, `${base}/hook?token=t`],
      );
    }
    const [oldMail, newMail] = mails;
    expect(oldMail?.text).not.toContain('approvals/confirm');
    const token = /approvals\/confirm\?t=([\w.-]+)/.exec(newMail?.text ?? '')?.[1] ?? '';
    const claims = verifyApprovalLink(LINK_SECRET, token, Math.floor(Date.now() / 1_000));
    expect(claims.ok && claims.claims.stepSeq).toBe(3);
  });

  it("REQ-462: a teams_bot delivery fails without the bot, off Microsoft's hosts, without a token, and a 401 drops the token", async () => {
    const posted: WebhookPost[] = [];
    const dropped: string[] = [];
    const post = (req: WebhookPost) => {
      posted.push(req);
      return Promise.resolve({ status: 401 });
    };
    const tokens = (get: () => Promise<string>): TeamsBotTokens => ({
      get,
      drop: (t) => {
        dropped.push(t);
      },
    });
    const once = async (
      opts: Parameters<typeof sender>[0],
      url = TEAMS_URL,
    ): Promise<Awaited<ReturnType<typeof row>>> => {
      const id = await delivery();
      await asTeamsBot(async () => {
        expect(await sender(opts).pass()).toBe(1);
      }, url);
      const r = await row(id);
      await db.pool.query(`UPDATE webhook_deliveries SET state = 'dead' WHERE id = $1`, [id]);
      return r;
    };
    const good = tokens(() => Promise.resolve('bot-token-2'));
    expect((await once({ post })).last_error).toMatch(/^teams_unavailable/);
    expect(
      (
        await once(
          { post, teams: { tokens: good } },
          'https://evil.example.com/v3/conversations/x/activities',
        )
      ).last_error,
    ).toMatch(/^invalid_request/);
    const noToken = tokens(() =>
      Promise.reject(
        new UpstreamError('upstream_http', 'permanent', 'token endpoint answered 401'),
      ),
    );
    expect((await once({ post, teams: { tokens: noToken } })).last_error).toMatch(
      /^teams_token: upstream_http/,
    );
    expect(posted).toHaveLength(0);
    const refused = await once({ post, teams: { tokens: good } });
    expect(refused).toMatchObject({ state: 'pending', attempts: 1, last_status: 401 });
    expect(dropped).toEqual(['bot-token-2']);
  });

  it('REQ-462: a token fetch cut short by shutdown gives the teams_bot delivery back with no attempt counted', async () => {
    // The token endpoint holds its answer, so the shutdown lands while the fetch is in flight.
    hang = true;
    const posted: WebhookPost[] = [];
    const abort = new AbortController();
    const tokens = createTeamsBotTokens({
      timeoutMs: 5_000,
      fetchToken: (signal) =>
        fetchClientCredentialsToken(
          { token_url: `${base}/token`, client_id: 'bot-app', client_auth: 'body' },
          'bot-secret',
          { timeoutMs: 5_000, signal },
        ),
    });
    const id = await delivery({}, 'run.waiting_approval');
    await asTeamsBot(async () => {
      onReceived = () => {
        abort.abort();
      };
      const pass = sender({
        abort,
        teams: { tokens, shutdown: abort.signal },
        post: (req) => {
          posted.push(req);
          return Promise.resolve({ status: 201 });
        },
      }).pass();
      const started = Date.now();
      await pass;
      expect(Date.now() - started).toBeLessThan(3_000);
    });
    expect(received.map((r) => r.body)).toEqual([expect.stringContaining('client_credentials')]);
    expect(posted).toHaveLength(0);
    expect(await row(id)).toMatchObject({
      state: 'pending',
      attempts: 0,
      last_error: null,
      lease_owner: null,
    });
  });

  it('REQ-237: a failed attempt is retried on the backoff schedule and starts the endpoint failure streak; a success ends it', async () => {
    answer = 503;
    const id = await delivery();
    const before = Date.now();
    await sender().pass();
    const r = await row(id);
    expect(r).toMatchObject({ state: 'pending', attempts: 1, last_status: 503, lease_owner: null });
    expect(r.last_error).toBe('receiver answered HTTP 503');
    // random 0.5 is no jitter: the first wait is exactly the schedule's 5 s.
    const wait = Number(r.next_attempt_at) - before;
    expect(wait).toBeGreaterThanOrEqual(RETRY_DELAYS_SECONDS[0] * 1_000 - 50);
    expect(wait).toBeLessThan(RETRY_DELAYS_SECONDS[0] * 1_000 + 2_000);
    expect((await endpoint()).failing_since).not.toBeNull();
    // Not due yet, so nothing is sent.
    expect(await sender().pass()).toBe(0);

    answer = 200;
    await db.pool.query('UPDATE webhook_deliveries SET next_attempt_at = now() WHERE id = $1', [
      id,
    ]);
    await sender().pass();
    expect(await row(id)).toMatchObject({ state: 'succeeded', attempts: 2, last_error: null });
    expect((await endpoint()).failing_since).toBeNull();
  });

  it('REQ-467: a retried approval event keeps its signed webhook ID and body', async () => {
    const id = await delivery({}, 'run.waiting_approval');
    answer = 503;
    expect(await sender().pass()).toBe(1);
    expect(await row(id)).toMatchObject({ state: 'pending', attempts: 1 });

    answer = 200;
    await db.pool.query('UPDATE webhook_deliveries SET next_attempt_at = now() WHERE id = $1', [
      id,
    ]);
    expect(await sender().pass()).toBe(1);
    expect(await row(id)).toMatchObject({ state: 'succeeded', attempts: 2 });
    expect(received).toHaveLength(2);
    const key = Buffer.from(secret.slice('whsec_'.length), 'base64');
    for (const { headers, body } of received) {
      expect(body).toBe(received[0]?.body);
      expect(JSON.parse(body)).toMatchObject({ type: 'run.waiting_approval' });
      expect(headers['webhook-id']).toBe(id);
      const timestamp = String(headers['webhook-timestamp']);
      const mac = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
      expect(headers['webhook-signature']).toBe(`v1,${mac}`);
    }
  });

  it('REQ-237: the schedule spans about three days, and the attempt after the last wait gives up as dead', async () => {
    const total = RETRY_DELAYS_SECONDS.reduce((a, b) => a + b, 0);
    expect(total / 86_400).toBeGreaterThan(2.9);
    expect(total / 86_400).toBeLessThan(3.5);
    answer = 500;
    const id = await delivery({ attempts: RETRY_DELAYS_SECONDS.length });
    await sender().pass();
    expect(await row(id)).toMatchObject({
      state: 'dead',
      attempts: RETRY_DELAYS_SECONDS.length + 1,
    });
  });

  it('REQ-237: an endpoint failing for the whole window is disabled as failing and nothing more is claimed for it', async () => {
    answer = 500;
    await db.pool.query(
      `UPDATE webhook_endpoints SET failing_since = now() - make_interval(secs => $1)`,
      [DISABLE_AFTER_SECONDS + 60],
    );
    const failing = await delivery();
    await sender().pass();
    expect(await endpoint()).toMatchObject({ disabled_reason: 'failing' });
    // Its pending deliveries are parked at the end of the due index, so claims skip them cheaply.
    expect((await row(failing)).next_attempt_at).toBe(Infinity);
    const queued = await delivery();
    expect(await sender().pass()).toBe(0);
    expect(await row(queued)).toMatchObject({ state: 'pending', attempts: 0 });
  });

  it('REQ-237: two failures that disable one endpoint together both settle without a deadlock', async () => {
    await db.pool.query(
      `UPDATE webhook_endpoints SET failing_since = now() - make_interval(secs => $1)`,
      [DISABLE_AFTER_SECONDS + 60],
    );
    const [a, b] = [await delivery(), await delivery()];
    await db.pool.query(
      `UPDATE webhook_deliveries SET lease_owner = 'worker-' || right(id, 1),
              lease_expires_at = now() + interval '1 minute'`,
    );
    const deadlocks: unknown[] = [];
    const uow = createUnitOfWork(
      createDb(workerPool),
      (ex) => ({ webhookSends: createWebhookSendRepository(ex) }),
      { workspaceId: ALL_WORKSPACES, onDeadlockRetry: (err) => deadlocks.push(err) },
    );
    const fail = (id: string, owner: string) =>
      uow.transaction(async (repos) => ({
        ok: true,
        ...(await repos.webhookSends.failed(id, owner, {
          status: 500,
          error: 'boom',
          retryAt: new Date(Date.now() + 60_000),
          disableAfterSeconds: DISABLE_AFTER_SECONDS,
        })),
      }));
    // Holding the endpoint lines both failures up behind it, so they race for it together.
    const holder = await db.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM webhook_endpoints WHERE id = $1 FOR UPDATE', [ENDPOINT]);
      const owner = (id: string) => `worker-${id.slice(-1)}`;
      const outcomes = Promise.allSettled([fail(a, owner(a)), fail(b, owner(b))]);
      for (let i = 0; ; i += 1) {
        const { rows } = await db.pool.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if ((rows[0]?.n ?? 0) >= 2) break;
        if (i > 200) throw new Error('the failures never queued on the endpoint');
        await new Promise((r) => setTimeout(r, 25));
      }
      await holder.query('COMMIT');
      const settled = await outcomes;
      expect(settled.map((o) => o.status)).toEqual(['fulfilled', 'fulfilled']);
      expect(deadlocks).toEqual([]);
    } finally {
      holder.release();
    }
    expect(await endpoint()).toMatchObject({ disabled_reason: 'failing' });
    expect(await row(a)).toMatchObject({ attempts: 1, lease_owner: null });
    expect(await row(b)).toMatchObject({ attempts: 1, lease_owner: null });
  });

  it('REQ-237: an outcome is fenced on the lease, and two senders never send one delivery twice', async () => {
    const ids = await Promise.all(Array.from({ length: 12 }, () => delivery()));
    await Promise.all([sender({ owner: 'worker-a' }).pass(), sender({ owner: 'worker-b' }).pass()]);
    await Promise.all([sender({ owner: 'worker-a' }).pass(), sender({ owner: 'worker-b' }).pass()]);
    const sentIds = received.map((r) => r.headers['webhook-id']);
    expect(new Set(sentIds).size).toBe(sentIds.length);
    expect([...sentIds].sort()).toEqual([...ids].sort());

    // A worker whose lease another took can't write its outcome over the new holder's.
    const id = await delivery();
    // The repository's calls in the sender's scope, one committed transaction each.
    const uow = createUnitOfWork(
      createDb(workerPool),
      (ex) => ({ webhookSends: createWebhookSendRepository(ex) }),
      { workspaceId: ALL_WORKSPACES },
    );
    const sends = async <T>(fn: (r: WebhookSendRepository) => Promise<T>): Promise<T> =>
      (
        await uow.transaction(async ({ webhookSends }) => ({
          ok: true,
          value: await fn(webhookSends),
        }))
      ).value;
    expect(await sends((r) => r.claim('worker-a', 60, 1))).toHaveLength(1);
    await db.pool.query(`UPDATE webhook_deliveries SET lease_owner = 'worker-b' WHERE id = $1`, [
      id,
    ]);
    expect(await sends((r) => r.succeeded(id, 'worker-a', 200))).toBe(false);
    expect(
      await sends((r) =>
        r.failed(id, 'worker-a', {
          status: 500,
          error: 'x',
          retryAt: new Date(),
          disableAfterSeconds: DISABLE_AFTER_SECONDS,
        }),
      ),
    ).toEqual({ leaseLost: true, endpointDisabled: false });
    expect(await row(id)).toMatchObject({ state: 'pending', attempts: 0, lease_owner: 'worker-b' });
  });

  it('REQ-237, REQ-268: through the SSRF guard a loopback receiver is refused and the attempt fails without sending', async () => {
    const guard = createSsrfGuardedAgent({ allow: [] });
    try {
      const id = await delivery();
      await sender({ dispatcher: guard }).pass();
      expect(received).toHaveLength(0);
      const r = await row(id);
      expect(r).toMatchObject({ state: 'pending', attempts: 1, last_status: null });
      expect(r.last_error).toMatch(/^destination_blocked: /);
    } finally {
      await guard.close();
    }
  });

  it('REQ-237: a receiver that never answers times out as a failed attempt', async () => {
    hang = true;
    const id = await delivery();
    await sender({ timeoutMs: 300 }).pass();
    const r = await row(id);
    expect(r).toMatchObject({ state: 'pending', attempts: 1, last_status: null });
    expect(r.last_error).toMatch(/^upstream_timeout: /);
  });

  it('REQ-237: shutdown aborts a send in flight and gives the delivery back with no attempt counted', async () => {
    hang = true;
    const id = await delivery();
    const abort = new AbortController();
    const pass = sender({ abort, timeoutMs: 5_000 }).pass();
    setTimeout(() => {
      abort.abort();
    }, 200);
    const started = Date.now();
    await pass;
    expect(Date.now() - started).toBeLessThan(3_000);
    expect(await row(id)).toMatchObject({ state: 'pending', attempts: 0, lease_owner: null });
  });

  it("REQ-237: when the workspace key can't be opened, nothing is sent and no attempt is counted", async () => {
    const real = createLocalSecretCipher(KEK);
    const down: SecretCipher = {
      currentKekId: real.currentKekId,
      newKey: (ws) => real.newKey(ws),
      unwrap: () => Promise.reject(new SecretsUnavailableError('key service down')),
      rewrap: (ws, k) => real.rewrap(ws, k),
      seal: (k, ref, v) => real.seal(k, ref, v),
      open: (k, ref, s) => real.open(k, ref, s),
    };
    const id = await delivery();
    const before = Date.now();
    await sender({ cipher: down }).pass();
    expect(received).toHaveLength(0);
    const r = await row(id);
    expect(r).toMatchObject({ state: 'pending', attempts: 0, lease_owner: null });
    expect(Number(r.next_attempt_at) - before).toBeGreaterThan(50_000);
  });

  it("REQ-763: a shredded workspace's delivery fails without holding back another tenant's in the same batch", async () => {
    const shredWs = `ws_shred_${suffix}`;
    const shredEndpoint = `whk_${'b'.repeat(24)}`;
    await db.pool.query(
      `INSERT INTO workspaces (id, org_id, name) VALUES ($1, 'org_default', 'Shredded')`,
      [shredWs],
    );
    await db.pool.query(
      `INSERT INTO workspace_keys (workspace_id, kek_id, wrapped_key, shredded_at)
       VALUES ($1, '0000000000000000', ''::bytea, now())`,
      [shredWs],
    );
    await db.pool.query(
      `INSERT INTO webhook_endpoints (id, workspace_id, url, event_types, secret_ciphertext)
       VALUES ($1, $2, $3, '{run.succeeded}', '\\x01'::bytea)`,
      [shredEndpoint, shredWs, `${base}/hook?token=s`],
    );
    try {
      await db.pool.query(
        `INSERT INTO webhook_deliveries (id, workspace_id, endpoint_id, event_id, event_type, payload)
         VALUES ('msg_ffffffffffffffffffffffff', $1, $2, '1-999999', 'run.succeeded', '{"type":"run.succeeded","data":{}}')`,
        [shredWs, shredEndpoint],
      );
      const live = await delivery();
      await sender().pass();
      expect(received).toHaveLength(1);
      expect(await row(live)).toMatchObject({ state: 'succeeded' });
      expect(await row('msg_ffffffffffffffffffffffff')).toMatchObject({
        attempts: 1,
        lease_owner: null,
        last_error: 'the workspace key was shredded',
      });
    } finally {
      await db.pool.query('DELETE FROM webhook_deliveries WHERE workspace_id = $1', [shredWs]);
      await db.pool.query('DELETE FROM webhook_endpoints WHERE workspace_id = $1', [shredWs]);
    }
  });

  it("REQ-763: a shredded workspace's email and teams_bot deliveries fail without leaving Relay", async () => {
    const shredWs = `ws_shred_ch_${suffix}`;
    const mailEndpoint = `whk_${'c'.repeat(24)}`;
    const botEndpoint = `whk_${'d'.repeat(24)}`;
    await db.pool.query(
      `INSERT INTO workspaces (id, org_id, name) VALUES ($1, 'org_default', 'Shredded channels')`,
      [shredWs],
    );
    await db.pool.query(
      `INSERT INTO workspace_keys (workspace_id, kek_id, wrapped_key, shredded_at)
       VALUES ($1, '0000000000000000', ''::bytea, now())`,
      [shredWs],
    );
    await db.pool.query(
      `INSERT INTO webhook_endpoints (id, workspace_id, url, event_types, secret_ciphertext, kind)
       VALUES ($1, $3, 'mailto:ops@example.com', '{run.succeeded}', '\\x01'::bytea, 'email'),
              ($2, $3, $4, '{run.succeeded}', '\\x01'::bytea, 'teams_bot')`,
      [mailEndpoint, botEndpoint, shredWs, TEAMS_URL],
    );
    const sends: string[] = [];
    const email: WebhookEmail = {
      transport: {
        name: 'smtp',
        send: (message) => {
          sends.push(message.to);
          return Promise.resolve({ messageId: 'em_x', status: 250, replayed: false });
        },
      },
      from: 'relay@example.com',
      credential: null,
      allowedDomains: [],
      timeoutMs: 2_000,
      templates: TEMPLATES,
    };
    const tokens: TeamsBotTokens = {
      get: () => {
        sends.push('teams');
        return Promise.resolve('bot-token');
      },
      drop: () => undefined,
    };
    try {
      await db.pool.query(
        `INSERT INTO webhook_deliveries (id, workspace_id, endpoint_id, event_id, event_type, payload)
         VALUES ('msg_eeeeeeeeeeeeeeeeeeeeeee1', $1, $2, '1-999991', 'run.succeeded', '{"type":"run.succeeded","data":{}}'),
                ('msg_eeeeeeeeeeeeeeeeeeeeeee2', $1, $3, '1-999992', 'run.succeeded', '{"type":"run.succeeded","data":{}}')`,
        [shredWs, mailEndpoint, botEndpoint],
      );
      expect(await sender({ email, teams: { tokens } }).pass()).toBe(2);
      expect(sends).toEqual([]);
      for (const id of ['msg_eeeeeeeeeeeeeeeeeeeeeee1', 'msg_eeeeeeeeeeeeeeeeeeeeeee2']) {
        expect(await row(id)).toMatchObject({
          attempts: 1,
          lease_owner: null,
          last_error: 'the workspace key was shredded',
        });
      }
    } finally {
      await db.pool.query('DELETE FROM webhook_deliveries WHERE workspace_id = $1', [shredWs]);
      await db.pool.query('DELETE FROM webhook_endpoints WHERE workspace_id = $1', [shredWs]);
    }
  });

  it('REQ-237: an outcome is counted only once its settle commits, and a lost lease counts no release', async () => {
    const counted: string[] = [];
    const metrics = {
      webhookAttempt: (o: string) => void counted.push(o),
      webhookEndpointDisabled: () => void counted.push('disabled'),
    };
    const sent = await delivery();
    await expect(sender({ metrics, rollbackSettles: true }).pass()).rejects.toThrow(
      'settle rolled back',
    );
    expect(await row(sent)).toMatchObject({
      state: 'pending',
      attempts: 0,
      lease_owner: 'worker-a',
    });
    await db.pool.query('DELETE FROM webhook_deliveries');
    answer = 500;
    await delivery();
    await expect(sender({ metrics, rollbackSettles: true }).pass()).rejects.toThrow(
      'settle rolled back',
    );
    expect(counted).toEqual([]);

    // Shutdown gives back a delivery whose lease another worker took meanwhile: nothing is released.
    await db.pool.query('DELETE FROM webhook_deliveries');
    const stolen = await delivery();
    const abort = new AbortController();
    const post = async (): Promise<{ status: number }> => {
      await db.pool.query(`UPDATE webhook_deliveries SET lease_owner = 'worker-b' WHERE id = $1`, [
        stolen,
      ]);
      abort.abort();
      throw new UpstreamError('upstream_timeout', 'transient', 'aborted');
    };
    await sender({ metrics, abort, post }).pass();
    expect(counted).toEqual([]);
    expect(await row(stolen)).toMatchObject({ lease_owner: 'worker-b' });
    await db.pool.query('DELETE FROM webhook_deliveries');
    await delivery();
    const held = new AbortController();
    const give = (): Promise<{ status: number }> => {
      held.abort();
      return Promise.reject(new UpstreamError('upstream_timeout', 'transient', 'aborted'));
    };
    await sender({ metrics, abort: held, post: give }).pass();
    expect(counted).toEqual(['released']);
  });

  it('REQ-237: a committed success, retry, give-up and endpoint disable are each counted once', async () => {
    const counted: string[] = [];
    const metrics = {
      webhookAttempt: (o: string) => void counted.push(o),
      webhookEndpointDisabled: () => void counted.push('disabled'),
    };
    await delivery();
    await sender({ metrics }).pass();
    expect(counted).toEqual(['succeeded']);

    answer = 500;
    await db.pool.query('DELETE FROM webhook_deliveries');
    await delivery();
    await sender({ metrics }).pass();
    expect(counted).toEqual(['succeeded', 'retrying']);

    await db.pool.query('DELETE FROM webhook_deliveries');
    await delivery({ attempts: RETRY_DELAYS_SECONDS.length });
    await sender({ metrics }).pass();
    expect(counted).toEqual(['succeeded', 'retrying', 'dead']);

    await db.pool.query('DELETE FROM webhook_deliveries');
    await db.pool.query(
      `UPDATE webhook_endpoints SET failing_since = now() - make_interval(secs => $1)`,
      [DISABLE_AFTER_SECONDS + 60],
    );
    await delivery();
    await sender({ metrics }).pass();
    expect(counted).toEqual(['succeeded', 'retrying', 'dead', 'retrying', 'disabled']);
  });

  it('REQ-237: a pass that fails still waits for every claimed delivery to settle', async () => {
    const broken = await delivery();
    const slow = await delivery();
    const post = async (req: WebhookPost): Promise<{ status: number }> => {
      if (req.headers['webhook-id'] === broken) throw new Error('not an upstream error');
      await new Promise((resolve) => setTimeout(resolve, 300));
      return { status: 200 };
    };
    await expect(sender({ post }).pass()).rejects.toThrow('not an upstream error');
    expect(await row(slow)).toMatchObject({ state: 'succeeded', lease_owner: null });
  });

  it('REQ-237: retention deletes finished deliveries past the window and keeps pending and recent ones', async () => {
    const oldDone = await delivery({ state: 'succeeded' });
    const oldDead = await delivery({ state: 'dead' });
    const oldPending = await delivery();
    const recent = await delivery({ state: 'succeeded' });
    await db.pool.query(
      `UPDATE webhook_deliveries SET created_at = now() - interval '40 days' WHERE id = ANY($1)`,
      [[oldDone, oldDead, oldPending]],
    );
    expect(await sender().purge(30 * 86_400, 100)).toBe(2);
    const left = await db.pool.query<{ id: string }>(
      'SELECT id FROM webhook_deliveries ORDER BY id',
    );
    expect(left.rows.map((r) => r.id)).toEqual([oldPending, recent].sort());
  });

  it('REQ-237: retention keeps an old delivery whose redelivery commits while the purge waits on it', async () => {
    const old = await delivery({ state: 'dead' });
    await db.pool.query(
      `UPDATE webhook_deliveries SET created_at = now() - interval '40 days' WHERE id = $1`,
      [old],
    );
    const redeliver = await db.pool.connect();
    try {
      await redeliver.query('BEGIN');
      await redeliver.query(`UPDATE webhook_deliveries SET state = 'pending' WHERE id = $1`, [old]);
      const purged = sender().purge(30 * 86_400, 100);
      for (let i = 0; ; i += 1) {
        const { rows } = await db.pool.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if ((rows[0]?.n ?? 0) > 0) break;
        if (i > 200) throw new Error('the purge never waited on the redelivery');
        await new Promise((r) => setTimeout(r, 25));
      }
      await redeliver.query('COMMIT');
      expect(await purged).toBe(0);
    } finally {
      redeliver.release();
    }
    expect(await row(old)).toMatchObject({ state: 'pending' });
  });
});
