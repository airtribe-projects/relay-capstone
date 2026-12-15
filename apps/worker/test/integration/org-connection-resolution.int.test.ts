import { readFileSync } from 'node:fs';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createLocalSecretCipher } from '@relay/clients';
import {
  createConnectionReader,
  createConnectionRepository,
  createDb,
  createOrgConnectionReader,
  createOrgConnectionRepository,
  createPool,
  createRepositories,
  createSecretReader,
  createSecretRepository,
  createUnitOfWork,
  DEFAULT_ORG_ID,
  type Repositories,
  type UnitOfWork,
} from '@relay/db';
import {
  connectionSecretRef,
  httpRequestExecutor,
  loadCatalog,
  retryPolicy,
  type Lease,
  type OutboundRequest,
  type SideEffectClient,
  type WorkflowDefinition,
} from '@relay/engine';
import { newRunId } from '../../../../test/harness/builders.js';
import { createTestDatabase, type TestDatabase } from '../../../../test/harness/test-db.js';
import { createConnectionResolver } from '../../src/services/connection-resolver.js';
import { createLeaseService, type LeaseService } from '../../src/services/lease-service.js';
import { createStepService } from '../../src/services/step-service.js';

// REQ-460 part four: a run pinned to an org connection opens it under the org key at step time,
// at the version the trigger pinned, and a run pinned to the workspace's own connection of the
// same name sends that one.

const catalog = loadCatalog(
  JSON.parse(
    readFileSync(new URL('../../../../pack/data/node_catalog.json', import.meta.url), 'utf8'),
  ),
);
const log = pino({ level: 'silent' });
const KEK = Buffer.alloc(32, 6);
const WS = 'ws_default';
const ORIGIN = 'https://api.example.test:443';
const cipher = createLocalSecretCipher(KEK);

let db: TestDatabase;
let pool: { end(): Promise<void> };
let kysely: ReturnType<typeof createDb>;
let uow: UnitOfWork<Repositories>;
let leases: LeaseService;
let seq = 0;
const sent: OutboundRequest[] = [];
const client: SideEffectClient = {
  send(req) {
    sent.push(req);
    return Promise.resolve({ status: 200, body: { ok: true }, replayed: false });
  },
};

function service(orgReads = true) {
  return createStepService({
    uow,
    catalog,
    stepCeiling: 1_000,
    retry: retryPolicy({ httpMaxRetries: 2, retryBaseMs: 2_000, retryCapMs: 30_000 }),
    random: () => 0.5,
    executors: { http_request: httpRequestExecutor({ client }) },
    connections: createConnectionResolver({
      // The worker names the run's workspace on every transaction, which the org reads need.
      uow: createUnitOfWork(
        kysely,
        (ex) => ({
          secretReads: createSecretReader(ex),
          connectionReads: createConnectionReader(ex),
          ...(orgReads ? { orgConnectionReads: createOrgConnectionReader(ex) } : {}),
        }),
        { workspaceId: WS },
      ),
      cipher,
    }),
  });
}

/** The org's next version of `name`, sealed as the api's org put does (D-3406). */
async function putOrg(
  name: string,
  token: string | null,
  opts: { origins?: readonly string[] } = {},
): Promise<number> {
  const work = createUnitOfWork(kysely, (ex) => ({
    conns: createOrgConnectionRepository(ex, { workspaceId: WS }),
  }));
  const res = await work.transaction(async ({ conns }) => {
    const stored = await conns.lockKey();
    let dataKey: Buffer;
    if (stored === null) {
      const made = await cipher.newKey(DEFAULT_ORG_ID);
      await conns.createKey(made.wrapped);
      dataKey = made.dataKey;
    } else {
      dataKey = await cipher.unwrap(DEFAULT_ORG_ID, stored);
    }
    const current = await conns.lock(name);
    const version = (current?.currentVersion ?? 0) + 1;
    const latest = current === null ? [] : await conns.versions(name);
    const added = await conns.addVersion({
      name,
      version,
      type: 'bearer',
      config: {},
      allowedOrigins: opts.origins ?? [ORIGIN],
      idempotency: 'unknown',
      secrets:
        token === null
          ? { kind: 'borrow', from: latest[0]?.secretsFrom ?? 1 }
          : {
              kind: 'own',
              ciphertext: cipher.seal(
                dataKey,
                connectionSecretRef(DEFAULT_ORG_ID, name, version),
                JSON.stringify({ token }),
              ),
            },
    });
    dataKey.fill(0);
    return { ok: true, version: added.version };
  });
  return res.version;
}

/** The workspace's own version of `name`, sealed under the workspace key (D-1270). */
async function putWorkspace(name: string, token: string): Promise<number> {
  const work = createUnitOfWork(kysely, (ex) => ({
    secrets: createSecretRepository(ex, { workspaceId: WS }),
    connections: createConnectionRepository(ex, { workspaceId: WS }),
  }));
  const res = await work.transaction(async ({ secrets, connections }) => {
    const stored = await secrets.lockKey();
    let dataKey: Buffer;
    if (stored === null) {
      const made = await cipher.newKey(WS);
      await secrets.createKey(made.wrapped);
      dataKey = made.dataKey;
    } else {
      dataKey = await cipher.unwrap(WS, stored);
    }
    const current = await connections.lock(name);
    const version = (current?.currentVersion ?? 0) + 1;
    const added = await connections.addVersion({
      name,
      version,
      type: 'bearer',
      config: {},
      allowedOrigins: [ORIGIN],
      secrets: {
        kind: 'own',
        ciphertext: cipher.seal(
          dataKey,
          connectionSecretRef(WS, name, version),
          JSON.stringify({ token }),
        ),
      },
    });
    dataKey.fill(0);
    return { ok: true, version: added.version };
  });
  return res.version;
}

function callWith(name: string): WorkflowDefinition {
  seq += 1;
  return {
    id: `wf_orgconn_${String(seq)}`,
    name: 'Org connection call',
    trigger: { type: 'manual' },
    entry: 'call',
    limits: { max_steps: 5 },
    nodes: [
      {
        id: 'call',
        type: 'http_request',
        params: {
          method: 'POST',
          url: 'https://api.example.test/charge',
          headers: { Authorization: { $connection: name } },
          body: { n: 1 },
        },
        next: null,
      },
    ],
  };
}

async function trigger(
  def: WorkflowDefinition,
  pins: { workspace?: Record<string, number>; org?: Record<string, number> },
): Promise<string> {
  const runId = newRunId();
  await uow.transaction(async (r) => {
    await r.workflows.create(def);
    await r.workflows.publish(def.id, def);
    const created = await r.runs.createQueued({
      runId,
      workflowId: def.id,
      snapshot: def,
      workflowVersion: 1,
      triggerType: 'manual',
      input: {},
      traceId: 'c'.repeat(32),
      traceParent: null,
      ...(pins.workspace === undefined ? {} : { connectionPins: pins.workspace }),
      ...(pins.org === undefined ? {} : { orgConnectionPins: pins.org }),
    });
    if (created.kind !== 'created') throw new Error(created.kind);
    await r.jobs.enqueue(runId);
    return { ok: true };
  });
  return runId;
}

async function claim(runId: string, with_ = leases): Promise<Lease | null> {
  const lease = await with_.claim();
  if (lease !== null && lease.runId !== runId) throw new Error('claimed the wrong run');
  return lease;
}

async function runOnce(runId: string, orgReads = true) {
  const lease = await claim(runId);
  if (lease === null) throw new Error('nothing to claim');
  await service(orgReads).runHandler(lease, {
    signal: new AbortController().signal,
    log,
    exclusive: (fn) => fn(),
  });
  const step = await db.pool.query<{ error: { code: string } | null }>(
    'SELECT error FROM steps WHERE run_id = $1',
    [runId],
  );
  const run = await db.pool.query<{ status: string }>('SELECT status FROM runs WHERE id = $1', [
    runId,
  ]);
  return { status: run.rows[0]?.status, error: step.rows[0]?.error?.code ?? null };
}

const FEATURES = ['secret_refs', 'connection_refs', 'org_connection_refs'] as const;

beforeAll(async () => {
  db = await createTestDatabase();
  const p = createPool(
    {
      connectionString: db.url,
      max: 4,
      applicationName: 'relay-worker:test',
      statementTimeoutMs: 5_000,
      idleInTransactionTimeoutMs: 15_000,
    },
    { onIdleClientError: () => undefined },
  );
  pool = p;
  kysely = createDb(p);
  uow = createUnitOfWork(kysely, createRepositories);
  leases = createLeaseService(
    uow,
    { owner: 'w1', leaseMs: 30_000, heartbeatMs: 5_000, maxReclaims: 10, features: [...FEATURES] },
    { log },
  );
});
beforeEach(async () => {
  sent.length = 0;
  await db.pool.query(
    `UPDATE jobs SET state = 'done', lease_owner = NULL, lease_expires_at = NULL`,
  );
});
afterAll(async () => {
  await pool.end();
  await db.drop();
});

describe('org connection resolution at step time (REQ-460 part four)', () => {
  it('REQ-460: a run pinned to an org version sends it, even after a later org put', async () => {
    const v1 = await putOrg('Crm', 'tok-org-first');
    const runId = await trigger(callWith('Crm'), { org: { Crm: v1 } });
    const needs = await db.pool.query<{ required_features: string[]; org: unknown }>(
      'SELECT required_features, org_connection_pins AS org FROM runs WHERE id = $1',
      [runId],
    );
    expect(needs.rows[0]).toEqual({
      required_features: ['connection_refs', 'org_connection_refs'],
      org: { Crm: 1 },
    });
    // A rotation after the trigger changes nothing for this run.
    await putOrg('Crm', 'tok-org-second');
    expect(await runOnce(runId)).toEqual({ status: 'succeeded', error: null });
    expect(sent.map((r) => r.headers['Authorization'])).toEqual(['Bearer tok-org-first']);
    // A new run pins the new version and sends it.
    const next = await trigger(callWith('Crm'), { org: { Crm: 2 } });
    await runOnce(next);
    expect(sent.map((r) => r.headers['Authorization'])).toEqual([
      'Bearer tok-org-first',
      'Bearer tok-org-second',
    ]);
  });

  it("REQ-460: a run pinned to the workspace's own connection of the name sends the workspace's", async () => {
    await putOrg('Shared', 'tok-org-shared');
    const own = await putWorkspace('Shared', 'tok-ws-shared');
    const runId = await trigger(callWith('Shared'), { workspace: { Shared: own } });
    expect(await runOnce(runId)).toEqual({ status: 'succeeded', error: null });
    expect(sent.map((r) => r.headers['Authorization'])).toEqual(['Bearer tok-ws-shared']);
  });

  it('REQ-460: an org connection disabled after the trigger fails the step and sends nothing', async () => {
    const v = await putOrg('Paused', 'tok-paused');
    const runId = await trigger(callWith('Paused'), { org: { Paused: v } });
    await db.pool.query(
      `UPDATE org_connections SET status = 'disabled' WHERE org_id = $1 AND name = 'Paused'`,
      [DEFAULT_ORG_ID],
    );
    expect(await runOnce(runId)).toEqual({ status: 'failed', error: 'connection_disabled' });
    expect(sent).toEqual([]);
  });

  it("REQ-460: an org version whose origins don't allow the host blocks before anything opens", async () => {
    const v = await putOrg('Narrow', 'tok-narrow', { origins: ['https://elsewhere.test:443'] });
    const runId = await trigger(callWith('Narrow'), { org: { Narrow: v } });
    expect(await runOnce(runId)).toEqual({ status: 'failed', error: 'destination_blocked' });
    expect(sent).toEqual([]);
  });

  it("REQ-460: a worker without org_connection_refs never claims an org-pinned run, and one that can't read org connections fails it as unusable", async () => {
    const v = await putOrg('Gated', 'tok-gated');
    const runId = await trigger(callWith('Gated'), { org: { Gated: v } });
    const older = createLeaseService(
      uow,
      {
        owner: 'w-old',
        leaseMs: 30_000,
        heartbeatMs: 5_000,
        maxReclaims: 10,
        features: ['secret_refs', 'connection_refs'],
      },
      { log },
    );
    expect(await claim(runId, older)).toBeNull();
    expect(await runOnce(runId, false)).toEqual({
      status: 'failed',
      error: 'connection_unusable',
    });
    expect(sent).toEqual([]);
  });
});
