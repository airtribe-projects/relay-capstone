import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDb,
  createOrgConnectionReader,
  createOrgConnectionRepository,
  createOrgKeyRepository,
  createUnitOfWork,
  createWorkspaceKeyRepository,
  WORKSPACE_SETTING,
  type OrgConnectionReader,
  type OrgConnectionRepository,
  type UnitOfWork,
} from '@relay/db';
import { WorkspaceKeyShreddedError } from '@relay/engine';
import { createTestDatabase, type TestDatabase } from '../../../../../test/harness/test-db.js';

// REQ-460 part four: org connections sit on an org data key, under RLS that shows the api and
// the worker only the org owning the workspace their transaction names.

const suffix = randomBytes(4).toString('hex');
const PASSWORD = randomBytes(12).toString('hex');
const API_LOGIN = `relay_api_orgconn_${suffix}`;
const WORKER_LOGIN = `relay_worker_orgconn_${suffix}`;
const KEY = { kekId: 'aaaaaaaaaaaaaaaa', wrappedKey: Buffer.from('wrapped-org') };

let db: TestDatabase;
let apiPool: pg.Pool;
let workerPool: pg.Pool;
let apiA: UnitOfWork<{ conns: OrgConnectionRepository }>;
let apiA2: UnitOfWork<{ conns: OrgConnectionRepository }>;
let apiB: UnitOfWork<{ conns: OrgConnectionRepository }>;

function urlAs(login: string): string {
  const u = new URL(db.url);
  u.username = login;
  u.password = PASSWORD;
  return u.toString();
}

function apiIn(workspaceId: string): UnitOfWork<{ conns: OrgConnectionRepository }> {
  return createUnitOfWork(
    createDb(apiPool),
    (ex) => ({ conns: createOrgConnectionRepository(ex, { workspaceId }) }),
    { workspaceId },
  );
}

function workerIn(workspaceId: string): UnitOfWork<{ reads: OrgConnectionReader }> {
  return createUnitOfWork(
    createDb(workerPool),
    (ex) => ({ reads: createOrgConnectionReader(ex) }),
    { workspaceId },
  );
}

async function seedConnection(
  uow: UnitOfWork<{ conns: OrgConnectionRepository }>,
  name: string,
  origin: string,
): Promise<void> {
  await uow.transaction(async ({ conns }) => {
    await conns.createKey(KEY);
    await conns.addVersion({
      name,
      version: 1,
      type: 'bearer',
      config: {},
      allowedOrigins: [origin],
      idempotency: 'unknown',
      secrets: { kind: 'own', ciphertext: Buffer.from(`sealed-${name}`) },
    });
    return { ok: true };
  });
}

beforeAll(async () => {
  db = await createTestDatabase();
  await db.pool.query(`
    CREATE ROLE ${API_LOGIN} LOGIN PASSWORD '${PASSWORD}' IN ROLE relay_api;
    CREATE ROLE ${WORKER_LOGIN} LOGIN PASSWORD '${PASSWORD}' IN ROLE relay_worker;
    INSERT INTO organizations (id, name) VALUES ('org_b', 'B');
    INSERT INTO workspaces (id, org_id, name) VALUES ('ws_a2', 'org_default', 'A2'),
      ('ws_b1', 'org_b', 'B1');
    INSERT INTO users (id, email, display_name) VALUES ('usr_oa', 'oa@a.example', 'OA'),
      ('usr_om', 'om@a.example', 'OM'), ('usr_ob', 'ob@b.example', 'OB');
    INSERT INTO org_memberships (user_id, org_id, role) VALUES ('usr_oa', 'org_default', 'admin'),
      ('usr_om', 'org_default', 'member'), ('usr_ob', 'org_b', 'owner');
  `);
  apiPool = new pg.Pool({ connectionString: urlAs(API_LOGIN), max: 2 });
  apiPool.on('error', () => undefined);
  workerPool = new pg.Pool({ connectionString: urlAs(WORKER_LOGIN), max: 2 });
  workerPool.on('error', () => undefined);
  apiA = apiIn('ws_default');
  apiA2 = apiIn('ws_a2');
  apiB = apiIn('ws_b1');
  await seedConnection(apiA, 'Shared', 'https://a.example:443');
  await seedConnection(apiB, 'Shared', 'https://b.example:443');
  await seedConnection(apiB, 'OnlyB', 'https://b.example:443');
});

afterAll(async () => {
  await apiPool.end();
  await workerPool.end();
  await db.pool.query(`DROP ROLE IF EXISTS ${API_LOGIN}; DROP ROLE IF EXISTS ${WORKER_LOGIN}`);
  await db.drop();
});

describe('org connection repository (REQ-460 part four)', () => {
  it('REQ-460: the api sees its own org connections from every workspace of the org, and no other org', async () => {
    const fromA2 = await apiA2.transaction(async ({ conns }) => ({
      ok: true,
      list: await conns.list(),
      onlyB: await conns.get('OnlyB'),
      key: await conns.lockKey(),
    }));
    expect(fromA2.list.map((c) => [c.name, c.allowedOrigins])).toEqual([
      ['Shared', ['https://a.example:443']],
    ]);
    expect(fromA2.onlyB).toBeNull();
    expect(fromA2.key).toEqual(KEY);
    const fromB = await apiB.transaction(async ({ conns }) => ({
      ok: true,
      names: (await conns.list()).map((c) => c.name),
    }));
    expect(fromB.names).toEqual(['OnlyB', 'Shared']);
  });

  it("REQ-460: the api role can't write or move a row into another org", async () => {
    const c = await apiPool.connect();
    try {
      await c.query('BEGIN');
      await c.query('SELECT set_config($1, $2, true)', [WORKSPACE_SETTING, 'ws_default']);
      // Each refusal aborts the transaction, so each runs under its own savepoint.
      const refused = async (statement: string, code: string) => {
        await c.query('SAVEPOINT s');
        await expect(c.query(statement)).rejects.toMatchObject({ code });
        await c.query('ROLLBACK TO SAVEPOINT s');
      };
      await refused(
        `INSERT INTO org_keys (org_id, kek_id, wrapped_key) VALUES ('org_b', '${KEY.kekId}', '\\x01')`,
        '42501',
      );
      expect(
        (await c.query(`UPDATE org_connections SET status = 'disabled' WHERE org_id = 'org_b'`))
          .rowCount,
      ).toBe(0);
      await refused(`UPDATE org_connections SET org_id = 'org_b'`, '42501');
      await refused(`DELETE FROM org_connection_versions`, '42501');
      // Versions are never rewritten, and the api can't shred an org key.
      await refused(`UPDATE org_connection_versions SET ciphertext = '\\x02'`, '42501');
      await refused(`UPDATE org_keys SET shredded_at = now()`, '42501');
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('REQ-460: only org owners and admins of the workspace org count as org admins', async () => {
    const seen = await apiA.transaction(async ({ conns }) => ({
      ok: true,
      admin: await conns.orgAdminOf('usr_oa'),
      member: await conns.orgAdminOf('usr_om'),
      otherOrgOwner: await conns.orgAdminOf('usr_ob'),
    }));
    expect(seen).toMatchObject({ admin: 'org_default', member: null, otherOrgOwner: null });
  });

  it('REQ-460: a new version borrows credentials of its type and resets the status unless disabled', async () => {
    const res = await apiA.transaction(async ({ conns }) => {
      await conns.lockKey();
      const current = await conns.lock('Shared');
      await conns.setStatus('Shared', 'disabled');
      const v2 = await conns.addVersion({
        name: 'Shared',
        version: (current?.currentVersion ?? 0) + 1,
        type: 'bearer',
        config: {},
        allowedOrigins: ['https://a.example:443', 'https://a2.example:443'],
        idempotency: 'honoured',
        secrets: { kind: 'borrow', from: 1 },
      });
      return { ok: true, v2, after: await conns.get('Shared') };
    });
    expect(res.v2).toMatchObject({ version: 2, secretsFrom: 1, idempotency: 'honoured' });
    expect(res.after).toMatchObject({ currentVersion: 2, status: 'disabled' });
    // The database refuses a borrow from a version of another type.
    await expect(
      apiA.transaction(async ({ conns }) => {
        await conns.addVersion({
          name: 'Shared',
          version: 3,
          type: 'api_key',
          config: { header: 'X-Key' },
          allowedOrigins: ['https://a.example:443'],
          idempotency: 'unknown',
          secrets: { kind: 'borrow', from: 1 },
        });
        return { ok: true };
      }),
    ).rejects.toMatchObject({ code: '23503' });
    await apiA.transaction(async ({ conns }) => {
      await conns.setStatus('Shared', 'unchecked');
      return { ok: true };
    });
  });

  it('REQ-460: the trigger resolves a workspace connection before the org one of the same name', async () => {
    await db.pool.query(`
      INSERT INTO workspace_keys (workspace_id, kek_id, wrapped_key)
        VALUES ('ws_a2', '0123456789abcdef', '\\x01');
      WITH c AS (INSERT INTO connections (workspace_id, name, type, current_version, status)
                 VALUES ('ws_a2', 'Shared', 'bearer', 1, 'disabled'))
      INSERT INTO connection_versions
        (workspace_id, name, version, type, config, allowed_origins, secrets_from, ciphertext)
      VALUES ('ws_a2', 'Shared', 1, 'bearer', '{}', ARRAY['https://ws.example:443'], 1, '\\x01');
    `);
    const resolve = (uow: UnitOfWork<{ conns: OrgConnectionRepository }>) =>
      uow.transaction(async ({ conns }) => ({
        ok: true,
        map: Object.fromEntries(await conns.resolve(['Shared', 'OnlyB', 'Nope'])),
      }));
    // ws_default has no workspace connection: the org's serves.
    expect((await resolve(apiA)).map).toEqual({ Shared: { scope: 'org', version: 2 } });
    // ws_a2's own, disabled, shadows the org's: the name is missing, never the org's.
    expect((await resolve(apiA2)).map).toEqual({});
    await db.pool.query(
      `UPDATE connections SET status = 'ok' WHERE workspace_id = 'ws_a2' AND name = 'Shared'`,
    );
    expect((await resolve(apiA2)).map).toEqual({ Shared: { scope: 'workspace', version: 1 } });
    expect((await resolve(apiB)).map).toEqual({
      Shared: { scope: 'org', version: 1 },
      OnlyB: { scope: 'org', version: 1 },
    });
  });

  it("REQ-460: the worker reads a pinned org version only for its transaction's workspace org", async () => {
    const read = (inWs: string, forWs: string) =>
      workerIn(inWs).transaction(async ({ reads }) => ({
        ok: true,
        key: await reads.key(forWs),
        v1: await reads.version(forWs, 'Shared', 1),
        v2: await reads.version(forWs, 'Shared', 2),
        onlyB: await reads.version(forWs, 'OnlyB', 1),
      }));
    const a = await read('ws_a2', 'ws_a2');
    expect(a.key).toEqual({ ...KEY, orgId: 'org_default' });
    expect(a.v2).toMatchObject({
      orgId: 'org_default',
      sealedVersion: 1,
      allowedOrigins: ['https://a.example:443', 'https://a2.example:443'],
    });
    expect(a.v2?.ciphertext.toString()).toBe('sealed-Shared');
    expect(a.onlyB).toBeNull();
    // A call naming another run's workspace finds nothing, even within the same org.
    expect(await read('ws_a2', 'ws_default')).toMatchObject({ key: null, v1: null, v2: null });
    // Org B's worker transaction sees B's, never A's.
    const b = await read('ws_b1', 'ws_b1');
    expect(b.v1?.orgId).toBe('org_b');
    expect(b.v2).toBeNull();
    // The role itself sees nothing without a workspace, and only that org's rows with one.
    const c = await workerPool.connect();
    try {
      await c.query('BEGIN');
      expect((await c.query('SELECT 1 FROM org_connection_versions')).rowCount).toBe(0);
      await c.query('SELECT set_config($1, $2, true)', [WORKSPACE_SETTING, '*']);
      expect((await c.query('SELECT 1 FROM org_keys')).rowCount).toBe(0);
      await c.query('SELECT set_config($1, $2, true)', [WORKSPACE_SETTING, 'ws_b1']);
      const orgs = await c.query<{ org_id: string }>(
        'SELECT DISTINCT org_id FROM org_connection_versions',
      );
      expect(orgs.rows).toEqual([{ org_id: 'org_b' }]);
      await expect(c.query(`UPDATE org_connections SET status = 'ok'`)).rejects.toMatchObject({
        code: '42501',
      });
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  });

  it('REQ-460: the rewrap tool finds org keys off their target KEK and moves them once', async () => {
    const keys = createOrgKeyRepository(createDb(db.pool));
    const orgs: Record<string, string> = { org_b: 'cccccccccccccccc' };
    const target = { install: 'bbbbbbbbbbbbbbbb', orgs };
    expect(await keys.countStale(target)).toBe(2);
    expect(await keys.countStale(target, 'org_b')).toBe(1);
    const owner = createUnitOfWork(createDb(db.pool), (ex) => ({
      keys: createOrgKeyRepository(ex),
    }));
    const moved = await owner.transaction(async ({ keys: k }) => {
      const stale = await k.lockStale(target, '', 10);
      const done: boolean[] = [];
      for (const s of stale)
        done.push(
          await k.rewrap(s, {
            kekId: orgs[s.orgId] ?? target.install,
            wrappedKey: Buffer.from(`re-${s.orgId}`),
          }),
        );
      return { ok: true, orgs: stale.map((s) => s.orgId), done };
    });
    expect(moved).toMatchObject({ orgs: ['org_b', 'org_default'], done: [true, true] });
    expect(await keys.countStale(target)).toBe(0);
    expect(await keys.auditWorkspace('org_default')).toBe('ws_default');
    // A stale wrap no longer matches, so a second rewrap of the same read does nothing.
    expect(
      await keys.rewrap(
        { orgId: 'org_b', kekId: KEY.kekId, wrappedKey: KEY.wrappedKey },
        { kekId: 'dddddddddddddddd', wrappedKey: Buffer.from('late') },
      ),
    ).toBe(false);
  });

  it("REQ-460, REQ-763: shredding an org's keys shreds its org key, and nothing mints a new one", async () => {
    await createWorkspaceKeyRepository(createDb(db.pool)).shredOrg('org_b');
    const row = await db.pool.query<{ len: number; shredded: boolean }>(
      `SELECT octet_length(wrapped_key) AS len, shredded_at IS NOT NULL AS shredded
         FROM org_keys WHERE org_id = 'org_b'`,
    );
    expect(row.rows).toEqual([{ len: 0, shredded: true }]);
    await expect(
      apiB.transaction(async ({ conns }) => ({ ok: true, key: await conns.lockKey() })),
    ).rejects.toBeInstanceOf(WorkspaceKeyShreddedError);
    await expect(
      apiB.transaction(async ({ conns }) => ({ ok: true, key: await conns.createKey(KEY) })),
    ).rejects.toBeInstanceOf(WorkspaceKeyShreddedError);
  });
});
