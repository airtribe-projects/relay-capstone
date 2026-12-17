import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, createPool, createUnitOfWork, createWebhookSendRepository } from '@relay/db';
import { createTestDatabase, type TestDatabase } from '../../../../test/harness/test-db.js';
import { ALL_WORKSPACES } from '../../src/tenancy/worker-scope.js';

// REQ-780: in multi mode the webhook claim passes over a suspended org's deliveries, as the job
// and eval claims do, so an org restored suspended (REQ-769) sends nothing until the operator
// lifts the hold. Runs as the relay_worker role, so the definer function's grant is proven too.

const suffix = randomBytes(4).toString('hex');
const WORKER_LOGIN = `relay_worker_whs_${suffix}`;
const PASSWORD = randomBytes(12).toString('hex');

let db: TestDatabase;
let workerPool: pg.Pool;

beforeAll(async () => {
  db = await createTestDatabase();
  await db.pool.query(
    `CREATE ROLE ${WORKER_LOGIN} LOGIN PASSWORD '${PASSWORD}' IN ROLE relay_worker`,
  );
  const url = new URL(db.url);
  url.username = WORKER_LOGIN;
  url.password = PASSWORD;
  workerPool = createPool(
    {
      connectionString: url.toString(),
      max: 2,
      applicationName: 'relay-worker:webhooks',
      statementTimeoutMs: 5_000,
      idleInTransactionTimeoutMs: 15_000,
    },
    { onIdleClientError: () => undefined },
  );
  await db.pool.query(`INSERT INTO organizations (id, name) VALUES ('org_whs', 'org_whs')`);
  await db.pool.query(
    `INSERT INTO workspaces (id, org_id, name) VALUES ('ws_whs', 'org_whs', 'ws_whs')`,
  );
  await db.pool.query(
    `INSERT INTO workspace_keys (workspace_id, kek_id, wrapped_key) VALUES ('ws_whs', '0123456789abcdef', '\\x0102'::bytea)`,
  );
  await db.pool.query(
    `INSERT INTO webhook_endpoints (id, workspace_id, url, event_types, secret_ciphertext)
     VALUES ('whk_bbbbbbbbbbbbbbbbbbbbbbbb', 'ws_whs', 'https://hooks.example/x', '{run.succeeded}', '\\x01'::bytea)`,
  );
  await db.pool.query(
    `INSERT INTO webhook_deliveries (id, workspace_id, endpoint_id, event_id, event_type, payload)
     VALUES ('msg_000000000000000000000001', 'ws_whs', 'whk_bbbbbbbbbbbbbbbbbbbbbbbb', '1-1', 'run.succeeded', '{"type":"run.succeeded"}')`,
  );
  await db.pool.query(
    `INSERT INTO org_suspensions (org_id, reason, suspended_by) VALUES ('org_whs', 'restored', 'usr_op')`,
  );
});
afterAll(async () => {
  await workerPool.end();
  await db.drop();
});

describe('webhook deliveries of a suspended org', () => {
  it("REQ-780: in multi mode a suspended org's due delivery stays pending until the hold is lifted", async () => {
    // As compose wires it: the sender's pass spans workspaces (REQ-714).
    const uow = createUnitOfWork(
      createDb(workerPool),
      (ex) => createWebhookSendRepository(ex, { skipSuspendedOrgs: true }),
      { workspaceId: ALL_WORKSPACES },
    );
    const claim = () =>
      uow.transaction(async (repo) => ({
        ok: true as const,
        ids: (await repo.claim('w', 30, 10)).map((d) => d.id),
      }));
    expect((await claim()).ids).toEqual([]);
    const row = await db.pool.query<{ state: string; lease_owner: string | null }>(
      `SELECT state, lease_owner FROM webhook_deliveries WHERE id = 'msg_000000000000000000000001'`,
    );
    expect(row.rows[0]).toEqual({ state: 'pending', lease_owner: null });
    await db.pool.query(`DELETE FROM org_suspensions WHERE org_id = 'org_whs'`);
    expect((await claim()).ids).toEqual(['msg_000000000000000000000001']);
  });
});
