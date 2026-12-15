import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLocalSecretCipher, kekId } from '@relay/clients';
import {
  createAuditRepository,
  createDb,
  createOrgConnectionRepository,
  createOrgKeyRepository,
  createSecretRepository,
  createUnitOfWork,
  DEFAULT_ORG_ID,
  DEFAULT_WORKSPACE_ID,
} from '@relay/db';
import { SecretIntegrityError } from '@relay/engine';
import { workspaceDataKey } from '../../../src/lib/workspace-key.js';
import { rewrapOrgKeys } from '../../../src/services/secret-rewrap-service.js';
import { createTestDatabase, type TestDatabase } from '../../../../../test/harness/test-db.js';

// REQ-460 part four: the org data key is wrapped bound to its org, made and rewrapped by the
// same helper as a workspace key, and moved by the rewrap tool after a KEK rotation.

const KEK = Buffer.alloc(32, 3);
const NEXT = Buffer.alloc(32, 4);
let db: TestDatabase;

beforeAll(async () => {
  db = await createTestDatabase();
  await db.pool.query(`INSERT INTO organizations (id, name) VALUES ('org_two', 'Two');
    INSERT INTO workspaces (id, org_id, name) VALUES ('ws_two', 'org_two', 'Two')`);
});
afterAll(async () => {
  await db.drop();
});

/** The org key of `workspaceId`'s org in the clear, made on first use; zeroed by the caller. */
async function orgKey(cipher: ReturnType<typeof createLocalSecretCipher>, workspaceId: string) {
  return createDb(db.pool)
    .transaction()
    .execute(async (trx) => {
      const repo = createOrgConnectionRepository(trx, { workspaceId });
      return workspaceDataKey(repo, cipher, await repo.orgId());
    });
}

const kekOf = async (org: string) =>
  (await db.pool.query<{ kek_id: string }>('SELECT kek_id FROM org_keys WHERE org_id = $1', [org]))
    .rows[0]?.kek_id;

describe('org key rewrap (REQ-460 part four)', () => {
  it('REQ-460: an org key opens only as its org, never as a workspace key, and every workspace of the org shares it', async () => {
    const cipher = createLocalSecretCipher(KEK);
    const made = await orgKey(cipher, DEFAULT_WORKSPACE_ID);
    expect(made.keyChange).toEqual({ change: 'created', after: { kek_id: kekId(KEK) } });
    const again = await orgKey(cipher, DEFAULT_WORKSPACE_ID);
    expect(again.keyChange).toBeNull();
    expect(again.key.equals(made.key)).toBe(true);
    const wrapped = (
      await db.pool.query<{ kek_id: string; wrapped_key: Buffer }>(
        'SELECT kek_id, wrapped_key FROM org_keys WHERE org_id = $1',
        [DEFAULT_ORG_ID],
      )
    ).rows[0];
    if (wrapped === undefined) throw new Error('no org key stored');
    const stored = { kekId: wrapped.kek_id, wrappedKey: wrapped.wrapped_key };
    // Bound to the org id: unwrapping it as the org's workspace fails to authenticate.
    await expect(cipher.unwrap(DEFAULT_WORKSPACE_ID, stored)).rejects.toBeInstanceOf(
      SecretIntegrityError,
    );
    // And a workspace key never opens as the org's.
    const wsKey = await createDb(db.pool)
      .transaction()
      .execute(async (trx) =>
        workspaceDataKey(
          createSecretRepository(trx, { workspaceId: DEFAULT_WORKSPACE_ID }),
          cipher,
          DEFAULT_WORKSPACE_ID,
        ),
      );
    const wsRow = (
      await db.pool.query<{ kek_id: string; wrapped_key: Buffer }>(
        'SELECT kek_id, wrapped_key FROM workspace_keys WHERE workspace_id = $1',
        [DEFAULT_WORKSPACE_ID],
      )
    ).rows[0];
    if (wsRow === undefined) throw new Error('no workspace key stored');
    await expect(
      cipher.unwrap(DEFAULT_ORG_ID, { kekId: wsRow.kek_id, wrappedKey: wsRow.wrapped_key }),
    ).rejects.toBeInstanceOf(SecretIntegrityError);
    for (const k of [made.key, again.key, wsKey.key]) k.fill(0);
  });

  it('REQ-460: after a rotation the tool moves every org key once, audits it, and the key still opens', async () => {
    const before = createLocalSecretCipher(KEK);
    const first = await orgKey(before, 'ws_two');
    const plain = Buffer.from(first.key);
    first.key.fill(0);
    const rotated = createLocalSecretCipher(NEXT, [KEK]);
    const uow = createUnitOfWork(createDb(db.pool), (ex) => ({
      orgKeys: createOrgKeyRepository(ex),
      auditIn: (workspaceId: string) => createAuditRepository(ex, { workspaceId }),
    }));
    // One org first: only it moves.
    expect(await rewrapOrgKeys({ uow, cipher: rotated, orgId: 'org_two' })).toEqual({
      rewrapped: 1,
      failed: [],
      remaining: 0,
    });
    expect([await kekOf('org_two'), await kekOf(DEFAULT_ORG_ID)]).toEqual([
      kekId(NEXT),
      kekId(KEK),
    ]);
    expect(await rewrapOrgKeys({ uow, cipher: rotated })).toEqual({
      rewrapped: 1,
      failed: [],
      remaining: 0,
    });
    expect(await rewrapOrgKeys({ uow, cipher: rotated })).toEqual({
      rewrapped: 0,
      failed: [],
      remaining: 0,
    });
    // The new KEK alone opens the same data key.
    const after = await orgKey(createLocalSecretCipher(NEXT), 'ws_two');
    expect(after.keyChange).toBeNull();
    expect(after.key.equals(plain)).toBe(true);
    after.key.fill(0);
    plain.fill(0);
    const audit = await db.pool.query<{
      workspace_id: string;
      target_id: string;
      summary: unknown;
    }>(
      `SELECT workspace_id, target_id, summary FROM audit_events
        WHERE action = 'org_key_rewrapped' ORDER BY target_id`,
    );
    expect(audit.rows).toEqual([
      {
        workspace_id: DEFAULT_WORKSPACE_ID,
        target_id: DEFAULT_ORG_ID,
        summary: { before: { kek_id: kekId(KEK) }, after: { kek_id: kekId(NEXT) } },
      },
      {
        workspace_id: 'ws_two',
        target_id: 'org_two',
        summary: { before: { kek_id: kekId(KEK) }, after: { kek_id: kekId(NEXT) } },
      },
    ]);
  });

  it('REQ-460: a key no configured KEK opens is reported and keeps its wrap', async () => {
    const stranger = createLocalSecretCipher(Buffer.alloc(32, 7));
    const uow = createUnitOfWork(createDb(db.pool), (ex) => ({
      orgKeys: createOrgKeyRepository(ex),
      auditIn: (workspaceId: string) => createAuditRepository(ex, { workspaceId }),
    }));
    expect(await rewrapOrgKeys({ uow, cipher: stranger })).toEqual({
      rewrapped: 0,
      failed: [DEFAULT_ORG_ID, 'org_two'],
      remaining: 2,
    });
    expect(await kekOf('org_two')).toBe(kekId(NEXT));
  });
});
