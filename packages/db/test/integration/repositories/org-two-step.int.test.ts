import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createAccessPolicyRepository,
  createDb,
  createPool,
  createTotpRepository,
  type AccessPolicyRepository,
  type TotpRepository,
} from '@relay/db';
import { createTestDatabase, type TestDatabase } from '../../../../../test/harness/test-db.js';

let db: TestDatabase;
let apiPool: pg.Pool;
let policies: AccessPolicyRepository;
let totp: TotpRepository;
const API_LOGIN = `relay_api_twostep_${randomBytes(4).toString('hex')}`;
const API_PASSWORD = randomBytes(12).toString('hex');

async function user(): Promise<string> {
  const id = `usr_${randomUUID()}`;
  await db.pool.query('INSERT INTO users (id, email) VALUES ($1, $2)', [id, `${id}@example.com`]);
  return id;
}

/** An org with an owner, an admin, a member and one workspace for its audit rows. */
async function org(): Promise<{
  id: string;
  ws: string;
  owner: string;
  admin: string;
  member: string;
}> {
  const id = `org_${randomUUID().slice(0, 8)}`;
  const ws = `ws_${randomUUID().slice(0, 8)}`;
  await db.pool.query('INSERT INTO organizations (id, name) VALUES ($1, $1)', [id]);
  await db.pool.query('INSERT INTO workspaces (id, org_id, name) VALUES ($1, $2, $1)', [ws, id]);
  const [owner, admin, member] = [await user(), await user(), await user()];
  for (const [who, role] of [
    [owner, 'owner'],
    [admin, 'admin'],
    [member, 'member'],
  ] as const) {
    await db.pool.query('INSERT INTO org_memberships (org_id, user_id, role) VALUES ($1, $2, $3)', [
      id,
      who,
      role,
    ]);
  }
  return { id, ws, owner, admin, member };
}

async function stored(orgId: string): Promise<boolean | undefined> {
  const { rows } = await db.pool.query<{ require_member_totp: boolean }>(
    'SELECT require_member_totp FROM organizations WHERE id = $1',
    [orgId],
  );
  return rows[0]?.require_member_totp;
}

async function auditRows(ws: string): Promise<Array<{ actor_id: string; summary: unknown }>> {
  const { rows } = await db.pool.query<{ actor_id: string; summary: unknown }>(
    `SELECT actor_id, summary FROM audit_events
      WHERE workspace_id = $1 AND action = 'org_two_step_changed' ORDER BY id`,
    [ws],
  );
  return rows;
}

beforeAll(async () => {
  db = await createTestDatabase();
  await db.pool.query(
    `CREATE ROLE ${API_LOGIN} LOGIN PASSWORD '${API_PASSWORD}' IN ROLE relay_api`,
  );
  const url = new URL(db.url);
  url.username = API_LOGIN;
  url.password = API_PASSWORD;
  apiPool = createPool(
    {
      connectionString: url.toString(),
      max: 2,
      applicationName: 'relay-api:test',
      statementTimeoutMs: 5_000,
      idleInTransactionTimeoutMs: 15_000,
    },
    { onIdleClientError: () => undefined },
  );
  // As the api role, so the grants are part of what's tested.
  policies = createAccessPolicyRepository(createDb(apiPool));
  totp = createTotpRepository(createDb(apiPool));
});
afterAll(async () => {
  await apiPool.end();
  await db.pool.query(`DROP ROLE IF EXISTS ${API_LOGIN}`);
  await db.drop();
});

describe("An org's two-step for members switch (REQ-725, D-3236)", () => {
  it('REQ-725: only the org owner can turn off two-step for members', async () => {
    const o = await org();
    const outsider = await user();
    expect(await policies.memberTotp(o.member, o.id)).toBe(true);
    expect(await policies.memberTotp(outsider, o.id)).toBeNull();
    expect(await policies.setMemberTotp(o.admin, o.id, false)).toBe(false);
    expect(await policies.setMemberTotp(o.member, o.id, false)).toBe(false);
    expect(await policies.setMemberTotp(outsider, o.id, false)).toBe(false);
    expect(await stored(o.id)).toBe(true);
    expect(await policies.setMemberTotp(o.owner, o.id, false)).toBe(true);
    expect(await stored(o.id)).toBe(false);
    expect(await policies.memberTotp(o.admin, o.id)).toBe(false);
    // Another org's owner can't reach this one.
    const other = await org();
    expect(await policies.setMemberTotp(other.owner, o.id, true)).toBe(false);
    expect(await stored(o.id)).toBe(false);
  });

  it('REQ-725: turning the setting off writes one audit row and an unchanged write writes none', async () => {
    const o = await org();
    expect(await policies.setMemberTotp(o.owner, o.id, true)).toBe(true);
    expect(await auditRows(o.ws)).toEqual([]);
    expect(await policies.setMemberTotp(o.owner, o.id, false)).toBe(true);
    expect(await policies.setMemberTotp(o.owner, o.id, false)).toBe(true);
    expect(await auditRows(o.ws)).toEqual([
      { actor_id: o.owner, summary: { require_member_totp: false } },
    ]);
    const { rows } = await db.pool.query(
      `SELECT area, target_type, target_id, outcome FROM audit_events
        WHERE workspace_id = $1 AND action = 'org_two_step_changed'`,
      [o.ws],
    );
    expect(rows).toEqual([
      { area: 'members', target_type: 'organization', target_id: o.id, outcome: 'success' },
    ]);
    expect(await policies.setMemberTotp(o.owner, o.id, true)).toBe(true);
    expect((await auditRows(o.ws)).map((r) => r.summary)).toEqual([
      { require_member_totp: false },
      { require_member_totp: true },
    ]);
  });

  it('REQ-725: the setting change is seen by relay_user_in_shared_org at once', async () => {
    const o = await org();
    expect(await totp.inSharedOrg(o.member)).toBe(true);
    await policies.setMemberTotp(o.owner, o.id, false);
    expect(await totp.inSharedOrg(o.member)).toBe(false);
    await policies.setMemberTotp(o.owner, o.id, true);
    expect(await totp.inSharedOrg(o.member)).toBe(true);
  });
});
