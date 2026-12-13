import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '../../../../test/harness/test-db.js';
import { composeWorker } from '../../src/compose.js';
import { loadWorkerConfig } from '../../src/config.js';

// REQ-745 (D-3002): the composed multi-mode worker's org due sampler reads across workspaces, as
// the queue gauges do, and the policy on jobs lets that read see every org. Without the scope
// every read threw UnscopedWorkerError, was logged every 30 s and left relay_org_jobs_due empty.
// The worker connects as a relay_worker login, as compose.multi.yaml runs it.
const PASSWORD = randomBytes(12).toString('hex');
const LOGIN = `relay_worker_od_${randomBytes(4).toString('hex')}`;
let db: TestDatabase;
beforeAll(async () => {
  db = await createTestDatabase();
  await db.pool.query(`
    INSERT INTO organizations (id, name) VALUES ('org_a', 'A'), ('org_b', 'B');
    INSERT INTO workspaces (id, org_id, name) VALUES ('ws_a', 'org_a', 'A'), ('ws_b', 'org_b', 'B');
    CREATE ROLE ${LOGIN} LOGIN PASSWORD '${PASSWORD}' IN ROLE relay_worker;
  `);
});
afterAll(async () => {
  // Roles belong to the cluster, so the database's drop would leave this one behind.
  await db.pool.query(`DROP ROLE IF EXISTS ${LOGIN}`);
  await db.drop();
});

const GATED = {
  name: 'Gated',
  trigger: { type: 'manual' },
  entry: 'gate',
  limits: { max_steps: 5 },
  nodes: [
    { id: 'gate', type: 'approval', params: { message: 'ok?' }, next: 'done' },
    { id: 'done', type: 'notify', params: { channel: 'chat', to: '#t', message: 'x' } },
  ],
};

/** `count` due ready jobs in `workspaceId`; the jobs trigger fills org_id from the workspace. */
async function dueJobs(workspaceId: string, count: number): Promise<void> {
  const workflowId = `wf_due_${workspaceId}`;
  const definition = { ...GATED, id: workflowId };
  await db.pool.query(
    `WITH w AS (
       INSERT INTO workflows (id, name, status, definition, published_at, published_version,
                              workspace_id)
       VALUES ($1, 'Gated', 'published', $2, now(), 1, $3)
       RETURNING id, workspace_id, definition)
     INSERT INTO workflow_versions (workspace_id, workflow_id, version, definition)
     SELECT workspace_id, id, 1, definition FROM w`,
    [workflowId, definition, workspaceId],
  );
  for (let i = 0; i < count; i += 1) {
    const runId = `run_${randomUUID()}`;
    await db.pool.query(
      `INSERT INTO runs (id, workflow_id, definition_snapshot, status, trigger_type, input,
                         trace_id, workspace_id, current_node_id)
       VALUES ($1, $2, $3, 'queued', 'manual', '{}', $4, $5, 'gate')`,
      [runId, workflowId, definition, randomUUID().replaceAll('-', ''), workspaceId],
    );
    await db.pool.query(
      `INSERT INTO jobs (run_id, state, run_at, workspace_id)
       VALUES ($1, 'ready', now() - interval '1 minute', $2)`,
      [runId, workspaceId],
    );
  }
}

function workerUrl(): string {
  const url = new URL(db.url);
  url.username = LOGIN;
  url.password = PASSWORD;
  return url.toString();
}

it("REQ-745: a multi-mode worker counts every org's due jobs into relay_org_jobs_due as relay_worker", async () => {
  await dueJobs('ws_a', 2);
  await dueJobs('ws_b', 1);
  // Row locks keep the worker's SKIP LOCKED claim off the jobs; the count's plain read still
  // sees them, so the gauge shows what the policy lets relay_worker read.
  const hold = await db.pool.connect();
  await hold.query('BEGIN');
  await hold.query('SELECT 1 FROM jobs FOR UPDATE');
  const worker = composeWorker(
    loadWorkerConfig({
      NODE_ENV: 'test',
      LOG_LEVEL: 'warn',
      DATABASE_URL: workerUrl(),
      WORKER_ID: 'org-due-1',
      WORKER_POLL_MS: '50',
      WORKER_DRAIN_MS: '1000',
      AI_MODEL: 'alpha-small',
      AI_API_KEY: 'mock-key',
      RELAY_PROFILE: 'production',
      RELAY_TENANCY: 'multi',
      RELAY_EMAIL_TRANSPORT: 'smtp',
      RELAY_SMTP_URL: 'smtps://relay@mail.example.com',
      RELAY_EMAIL_FROM: 'Relay <relay@example.com>',
      // The default metrics bind is 127.0.0.1, which multi mode protects like any service host.
      METRICS_HOST: '0.0.0.0',
    }),
  );
  try {
    // A failed read clears the gauge; a read the policy filtered to nothing shows only `other`.
    const deadline = Date.now() + 10_000;
    let values: readonly { labels: Record<string, unknown>; value: number }[] = [];
    while (Date.now() < deadline) {
      const metric = worker.metrics.registry.getSingleMetric('relay_org_jobs_due');
      values = metric === undefined ? [] : (await metric.get()).values;
      if (values.length > 0) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    expect(
      [...values].sort((x, y) => String(x.labels.org_id).localeCompare(String(y.labels.org_id))),
    ).toEqual([
      { labels: { org_id: 'org_a' }, value: 2 },
      { labels: { org_id: 'org_b' }, value: 1 },
      { labels: { org_id: 'other' }, value: 0 },
    ]);
  } finally {
    await hold.query('ROLLBACK');
    hold.release();
    await worker.shutdown.stop();
    await worker.shutdown.close();
  }
}, 30_000);
