import { randomBytes } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createApiKeyRepository,
  createDb,
  createOrgRepository,
  withWorkspace,
  type OrgRepository,
} from '@relay/db';
import { insertWorkflow, newRunId } from '../../../../../test/harness/builders.js';
import { createTestDatabase, type TestDatabase } from '../../../../../test/harness/test-db.js';

// Through a relay_api login, so the functions run with the grants the api has (REQ-733, D-2404).
let db: TestDatabase;
let apiPool: pg.Pool;
let orgs: OrgRepository;

const OWN = 'usr_r_own';
const ADM = 'usr_r_adm';
const MEM = 'usr_r_mem';
const BOB = 'usr_r_bob';
const PAT = 'usr_r_pat';
const WSO = 'usr_r_wso';
const OUT = 'usr_r_out';

async function gate(
  wf: string,
  node: string,
  required: number,
  approvers: string[],
  input: Record<string, unknown> = {},
  assigneePath: string | null = null,
  backups: string[] = [],
): Promise<string> {
  await db.pool.query(
    `INSERT INTO approval_policies (workspace_id, workflow_id, node_id, version, required_approvals,
       approver_user_ids, created_by, assignee_input_path, escalate_after_seconds,
       escalation_user_ids)
     VALUES ('ws_r_a', $1, $2, 1, $3, $4, $5, $6, $7, $8)`,
    [wf, node, required, approvers, OWN, assigneePath, backups.length > 0 ? 600 : null, backups],
  );
  const run = newRunId();
  await db.pool.query(
    `INSERT INTO runs (id, workflow_id, workspace_id, definition_snapshot, status, trigger_type,
                       input, trace_id)
     SELECT $1, w.id, w.workspace_id, w.definition, 'waiting_approval', 'manual', $2, $3
       FROM workflows w WHERE w.id = $4`,
    [run, input, randomBytes(16).toString('hex'), wf],
  );
  await db.pool.query(
    `INSERT INTO steps (run_id, step_seq, node_id, node_type, status, workspace_id)
     VALUES ($1, 1, $2, 'approval', 'waiting', 'ws_r_a')`,
    [run, node],
  );
  const id = `apr_${randomBytes(6).toString('hex')}`;
  await db.pool.query(
    `INSERT INTO approvals (id, run_id, workspace_id, node_id, step_seq, message)
     VALUES ($1, $2, 'ws_r_a', $3, 1, 'm')`,
    [id, run, node],
  );
  return id;
}

async function rolesOf(user: string): Promise<unknown> {
  const res = await db.pool.query(
    `SELECT (SELECT json_agg(json_build_array(org_id, role, created_at) ORDER BY org_id)
               FROM org_memberships WHERE user_id = $1) AS org,
            (SELECT json_agg(json_build_array(workspace_id, role, created_at) ORDER BY workspace_id)
               FROM workspace_memberships WHERE user_id = $1) AS ws`,
    [user],
  );
  return res.rows[0];
}

beforeAll(async () => {
  db = await createTestDatabase();
  await db.pool.query(`
    INSERT INTO users (id, email) VALUES
      ('${OWN}', 'own@example.com'), ('${ADM}', 'adm@example.com'), ('${MEM}', 'mem@example.com'),
      ('${BOB}', 'bob@example.com'), ('${PAT}', 'pat@example.com'), ('${WSO}', 'wso@example.com'),
      ('${OUT}', 'out@example.com');
    INSERT INTO organizations (id, name, slug, personal) VALUES ('org_r', 'Rem', 'rem', false);
    INSERT INTO workspaces (id, org_id, name, slug) VALUES
      ('ws_r_a', 'org_r', 'A', 'aaa'), ('ws_r_b', 'org_r', 'B', 'bbb');
    INSERT INTO org_memberships (user_id, org_id, role, created_at) VALUES
      ('${OWN}', 'org_r', 'owner', now()), ('${ADM}', 'org_r', 'admin', now()),
      ('${MEM}', 'org_r', 'member', now() - interval '30 days'), ('${BOB}', 'org_r', 'member', now()),
      ('${PAT}', 'org_r', 'member', now());
    INSERT INTO workspace_memberships (workspace_id, user_id, role, created_at) VALUES
      ('ws_r_a', '${OWN}', 'owner', now()), ('ws_r_b', '${OWN}', 'owner', now()),
      ('ws_r_a', '${MEM}', 'editor', now() - interval '20 days'),
      ('ws_r_b', '${MEM}', 'viewer', now() - interval '10 days'),
      ('ws_r_a', '${BOB}', 'approver', now()), ('ws_r_a', '${PAT}', 'viewer', now()),
      ('ws_r_b', '${WSO}', 'editor', now());
    INSERT INTO api_keys (id, workspace_id, name, prefix, secret_sha256, scopes, created_by_user_id,
                          revoked_at)
    VALUES
      ('key_r_live', 'ws_r_a', 'k', 'rly_test_remkey01', decode(repeat('04', 32), 'hex'),
       '{workflows:read}', '${MEM}', NULL),
      ('key_r_old', 'ws_r_a', 'k', 'rly_test_remkey02', decode(repeat('05', 32), 'hex'),
       '{workflows:read}', '${MEM}', now() - interval '1 day');
    INSERT INTO api_keys (id, workspace_id, name, prefix, secret_sha256, scopes, created_by_user_id,
                          created_at, expires_at)
    VALUES ('key_r_exp', 'ws_r_a', 'k', 'rly_test_remkey04', decode(repeat('07', 32), 'hex'),
            '{workflows:read}', '${MEM}', now() - interval '2 days', now() - interval '1 hour');
  `);
  const wf = await insertWorkflow(db.pool, { workspaceId: 'ws_r_a' });
  // Two needed from Mia and Bob: Bob alone can't finish it.
  await gate(wf, 'two_of_two', 2, [MEM, BOB]);
  // One needed: Bob still can.
  await gate(wf, 'one_of_two', 1, [MEM, BOB]);
  // Mia voted already; her vote stays.
  const voted = await gate(wf, 'voted', 2, [MEM, BOB]);
  await db.pool.query(
    `INSERT INTO approval_votes (approval_id, workspace_id, user_id, role)
     VALUES ($1, 'ws_r_a', '${MEM}', 'editor')`,
    [voted],
  );
  // The run's input names her as the assignee.
  await gate(wf, 'assignee', 1, [BOB], { owner: 'MEM@example.com' }, 'owner');
  // Anyone may decide: she isn't named.
  await gate(wf, 'anyone', 1, []);
  // Named only as the backup; Bob can still finish it.
  await gate(wf, 'backup', 1, [BOB], {}, null, [MEM]);
  // The other approver isn't in the workspace, so without her no one can.
  await gate(wf, 'left_alone', 1, [MEM, OUT]);
  // A version saved after the runs started doesn't apply to them, as the decision path pins it.
  await db.pool.query(
    `INSERT INTO approval_policies (workspace_id, workflow_id, node_id, version, required_approvals,
       approver_user_ids, created_by)
     VALUES ('ws_r_a', $1, 'two_of_two', 2, 1, $2, $3), ('ws_r_a', $1, 'one_of_two', 2, 1, $2, $3)`,
    [wf, [BOB], OWN],
  );
  const login = `relay_rem_${randomBytes(5).toString('hex')}`;
  const password = randomBytes(16).toString('hex');
  await db.pool.query(`CREATE ROLE ${login} LOGIN PASSWORD '${password}' IN ROLE relay_api`);
  const url = new URL(db.url);
  url.username = login;
  url.password = password;
  apiPool = new pg.Pool({ connectionString: url.toString(), max: 2 });
  apiPool.on('error', () => undefined);
  orgs = createOrgRepository(createDb(apiPool));
});
afterAll(async () => {
  await apiPool.end();
  await db.drop();
});

describe('member removal impact and undo (REQ-733, D-2404)', () => {
  it('REQ-733: says which waiting approvals name the member, which would stall, and which they voted on', async () => {
    expect(await orgs.removalImpact(ADM, 'org_r', MEM)).toEqual({
      blocked: null,
      // The expired key already doesn't work.
      apiKeys: 1,
      approvalsNamed: 5,
      approvalsStalled: 2,
      approvalsVoted: 1,
    });
    // Leaving yourself gets the same answer; anyone else's needs an owner or admin.
    expect(await orgs.removalImpact(MEM, 'org_r', MEM)).toMatchObject({ approvalsNamed: 5 });
    expect(await orgs.removalImpact(MEM, 'org_r', BOB)).toBe('denied');
    expect(await orgs.removalImpact(OUT, 'org_r', MEM)).toBe('denied');
    expect(await orgs.removalImpact(ADM, 'org_r', OWN)).toMatchObject({ blocked: 'protected' });
    expect(await orgs.removalImpact(ADM, 'org_r', OUT)).toMatchObject({ blocked: 'not_member' });
  });

  it('REQ-733: undo puts back org and workspace roles with their join dates, and only the keys the removal revoked', async () => {
    const before = await rolesOf(MEM);
    expect(await orgs.removeMember(ADM, 'org_r', MEM)).toBe('done');
    expect(await rolesOf(MEM)).toEqual({ org: null, ws: null });
    // Only an owner or admin brings someone back.
    expect(await orgs.undoRemoval(MEM, 'org_r', MEM)).toBe('denied');
    expect(await orgs.undoRemoval(BOB, 'org_r', MEM)).toBe('denied');
    expect(await orgs.undoRemoval(OWN, 'org_r', MEM)).toBe('done');
    expect(await rolesOf(MEM)).toEqual(before);
    const keys = await db.pool.query(
      `SELECT id, revoked_at IS NOT NULL AS revoked FROM api_keys
        WHERE created_by_user_id = '${MEM}' ORDER BY id`,
    );
    expect(keys.rows).toEqual([
      { id: 'key_r_exp', revoked: false },
      { id: 'key_r_live', revoked: false },
      { id: 'key_r_old', revoked: true },
    ]);
    // Approvals and votes are as they were.
    const approvals = await db.pool.query(
      `SELECT (SELECT count(*)::int FROM approvals WHERE status <> 'pending') AS decided,
              (SELECT count(*)::int FROM approval_votes) AS votes`,
    );
    expect(approvals.rows[0]).toEqual({ decided: 0, votes: 1 });
    // Done once.
    expect(await orgs.undoRemoval(OWN, 'org_r', MEM)).toBe('not_found');
  });

  it('REQ-733: a key revoked again after the removal stays revoked', async () => {
    expect(await orgs.removeMember(ADM, 'org_r', MEM)).toBe('done');
    await db.pool.query(
      `UPDATE api_keys SET revoked_at = now() + interval '1 second' WHERE id = 'key_r_live'`,
    );
    expect(await orgs.undoRemoval(ADM, 'org_r', MEM)).toBe('done');
    const key = await db.pool.query(
      `SELECT revoked_at IS NOT NULL AS revoked FROM api_keys WHERE id = 'key_r_live'`,
    );
    expect(key.rows[0]).toEqual({ revoked: true });
  });

  it('REQ-733: no undo after 15 minutes, or once they are back another way', async () => {
    expect(await orgs.removeMember(ADM, 'org_r', MEM)).toBe('done');
    await db.pool.query(
      `UPDATE org_member_removals SET removed_at = now() - interval '16 minutes'
        WHERE user_id = '${MEM}' AND closed_at IS NULL`,
    );
    expect(await orgs.undoRemoval(ADM, 'org_r', MEM)).toBe('not_found');
    await db.pool.query(
      `UPDATE org_member_removals SET removed_at = now() WHERE user_id = '${MEM}' AND closed_at IS NULL`,
    );
    await db.pool.query(
      `INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ('ws_r_b', '${MEM}', 'viewer')`,
    );
    expect(await orgs.undoRemoval(ADM, 'org_r', MEM)).toBe('already_member');
  });

  it('REQ-733: leaving keeps nothing to undo; a workspace-only member comes back without an org role', async () => {
    expect(await orgs.removeMember(PAT, 'org_r', PAT)).toBe('done');
    expect(await orgs.undoRemoval(ADM, 'org_r', PAT)).toBe('not_found');
    const before = await rolesOf(WSO);
    expect(await orgs.removeMember(ADM, 'org_r', WSO)).toBe('done');
    expect(await orgs.undoRemoval(ADM, 'org_r', WSO)).toBe('done');
    expect(await rolesOf(WSO)).toEqual(before);
    expect(await orgs.undoRemoval(ADM, 'org_r', OUT)).toBe('not_found');
  });

  it('REQ-733: the impact says when removal is refused for someone who owns a workspace alone', async () => {
    await db.pool.query(`
      INSERT INTO users (id, email) VALUES ('usr_r_solo', 'solo@example.com');
      INSERT INTO workspaces (id, org_id, name, slug) VALUES ('ws_r_solo', 'org_r', 'Solo', 'solo');
      INSERT INTO org_memberships (user_id, org_id, role) VALUES ('usr_r_solo', 'org_r', 'member');
      INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES
        ('ws_r_solo', 'usr_r_solo', 'owner');
    `);
    expect(await orgs.removalImpact(ADM, 'org_r', 'usr_r_solo')).toMatchObject({
      blocked: 'last_owner',
    });
  });

  it('REQ-733: only the latest removal can be undone; leaving after a rejoin leaves nothing to undo', async () => {
    await db.pool.query(`UPDATE api_keys SET revoked_at = NULL WHERE id = 'key_r_live'`);
    expect(await orgs.removeMember(ADM, 'org_r', MEM)).toBe('done');
    // Back by invite, then gone on her own.
    await db.pool.query(
      `INSERT INTO org_memberships (user_id, org_id, role) VALUES ('${MEM}', 'org_r', 'member')`,
    );
    expect(await orgs.removeMember(MEM, 'org_r', MEM)).toBe('done');
    expect(await orgs.undoRemoval(ADM, 'org_r', MEM)).toBe('not_found');
    const key = await db.pool.query(
      `SELECT revoked_at IS NOT NULL AS revoked FROM api_keys WHERE id = 'key_r_live'`,
    );
    expect(key.rows[0]).toEqual({ revoked: true });
    await db.pool.query(
      `INSERT INTO org_memberships (user_id, org_id, role) VALUES ('${MEM}', 'org_r', 'member')`,
    );
  });

  it('REQ-733: undo skips a workspace the org no longer has, and with nothing to put back leaves the removal open', async () => {
    const LEA = 'usr_r_lea';
    await db.pool.query(`
      INSERT INTO users (id, email) VALUES ('${LEA}', 'lea@example.com');
      INSERT INTO organizations (id, name, slug, personal) VALUES ('org_r2', 'Other', 'other', false);
      INSERT INTO workspaces (id, org_id, name, slug) VALUES
        ('ws_r_c', 'org_r', 'C', 'ccc'), ('ws_r_d', 'org_r', 'D', 'ddd');
      INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES
        ('ws_r_c', '${OWN}', 'owner'), ('ws_r_d', '${OWN}', 'owner'),
        ('ws_r_c', '${LEA}', 'editor'), ('ws_r_d', '${LEA}', 'viewer');
      INSERT INTO api_keys (id, workspace_id, name, prefix, secret_sha256, scopes, created_by_user_id)
      VALUES ('key_r_lea', 'ws_r_d', 'k', 'rly_test_remkey03', decode(repeat('06', 32), 'hex'),
              '{workflows:read}', '${LEA}');
    `);
    expect(await orgs.removeMember(ADM, 'org_r', LEA)).toBe('done');
    await db.pool.query(`UPDATE workspaces SET org_id = 'org_r2' WHERE id IN ('ws_r_c', 'ws_r_d')`);
    // A workspace-only member with nowhere to go back to: nothing is spent.
    expect(await orgs.undoRemoval(ADM, 'org_r', LEA)).toBe('not_found');
    await db.pool.query(`UPDATE workspaces SET org_id = 'org_r' WHERE id = 'ws_r_c'`);
    expect(await orgs.undoRemoval(ADM, 'org_r', LEA)).toBe('done');
    const back = await db.pool.query(
      `SELECT workspace_id FROM workspace_memberships WHERE user_id = '${LEA}' ORDER BY workspace_id`,
    );
    expect(back.rows).toEqual([{ workspace_id: 'ws_r_c' }]);
    // The key sits in a workspace the org no longer has, so it stays revoked.
    const key = await db.pool.query(
      `SELECT revoked_at IS NOT NULL AS revoked FROM api_keys WHERE id = 'key_r_lea'`,
    );
    expect(key.rows[0]).toEqual({ revoked: true });
  });

  it('REQ-733: undo waits behind the workspace member lock account deletion takes, and two undos restore once', async () => {
    const SAM = 'usr_r_sam';
    await db.pool.query(`
      INSERT INTO users (id, email) VALUES ('${SAM}', 'sam@example.com');
      INSERT INTO org_memberships (user_id, org_id, role) VALUES ('${SAM}', 'org_r', 'member');
      INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ('ws_r_a', '${SAM}', 'viewer');
    `);
    expect(await orgs.removeMember(ADM, 'org_r', SAM)).toBe('done');
    const holder = await db.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(
        `SELECT pg_advisory_xact_lock(hashtextextended('relay.members:ws_r_a', 0))`,
      );
      const undo = orgs.undoRemoval(ADM, 'org_r', SAM);
      let waiting = 0;
      for (let i = 0; i < 100 && waiting === 0; i += 1) {
        await new Promise((r) => setTimeout(r, 20));
        const res = await db.pool.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE wait_event_type = 'Lock' AND wait_event = 'advisory'
              AND query LIKE '%relay_undo_org_member_removal%'`,
        );
        waiting = res.rows[0]?.n ?? 0;
      }
      expect(waiting).toBe(1);
      await holder.query('COMMIT');
      expect(await undo).toBe('done');
    } finally {
      holder.release();
    }
    expect(await orgs.removeMember(ADM, 'org_r', SAM)).toBe('done');
    const both = await Promise.all([
      orgs.undoRemoval(ADM, 'org_r', SAM),
      orgs.undoRemoval(OWN, 'org_r', SAM),
    ]);
    expect(both.sort()).toEqual(['done', 'not_found']);
  });
});

describe('member removal undo keeps to what the removal took (REQ-733, D-3440)', () => {
  async function member(id: string, wsRole: string): Promise<void> {
    await db.pool.query(`INSERT INTO users (id, email) VALUES ($1, $1 || '@example.com')`, [id]);
    await rejoin(id, wsRole);
  }
  async function rejoin(id: string, wsRole: string): Promise<void> {
    await db.pool.query(
      `INSERT INTO org_memberships (user_id, org_id, role) VALUES ($1, 'org_r', 'member')`,
      [id],
    );
    await db.pool.query(
      `INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ('ws_r_a', $1, $2)`,
      [id, wsRole],
    );
  }
  async function key(id: string, user: string, scopes: string[], prefix: string): Promise<void> {
    await db.pool.query(
      `INSERT INTO api_keys (id, workspace_id, name, prefix, secret_sha256, scopes, created_by_user_id)
       VALUES ($1, 'ws_r_a', 'k', $2, decode(md5($1) || md5($1), 'hex'), $3, $4)`,
      [id, prefix, scopes, user],
    );
  }
  async function revoked(id: string): Promise<boolean> {
    const res = await db.pool.query<{ revoked: boolean }>(
      `SELECT revoked_at IS NOT NULL AS revoked FROM api_keys WHERE id = $1`,
      [id],
    );
    return res.rows[0]?.revoked ?? false;
  }

  it('REQ-733: a key revoked through the keys api while the removal held it stays revoked after undo', async () => {
    const KAY = 'usr_r_kay';
    await member(KAY, 'editor');
    await key('key_r_kay1', KAY, ['workflows:read'], 'rly_test_remkey11');
    await key('key_r_kay2', KAY, ['workflows:read'], 'rly_test_remkey12');
    expect(await orgs.removeMember(ADM, 'org_r', KAY)).toBe('done');
    // The workspace admin revokes one of them while it is already revoked by the removal.
    const outcome = await withWorkspace(createDb(apiPool), 'ws_r_a', (trx) =>
      createApiKeyRepository(trx, { workspaceId: 'ws_r_a' }).revoke('key_r_kay1'),
    );
    expect(outcome).toBe('held_revoked');
    const again = await withWorkspace(createDb(apiPool), 'ws_r_a', (trx) =>
      createApiKeyRepository(trx, { workspaceId: 'ws_r_a' }).revoke('key_r_kay1'),
    );
    expect(again).toBe('already_revoked');
    expect(await orgs.undoRemoval(ADM, 'org_r', KAY)).toBe('done');
    expect(await revoked('key_r_kay1')).toBe(true);
    expect(await revoked('key_r_kay2')).toBe(false);
  });

  it('REQ-733: undo puts back the project caps the removal took', async () => {
    const CAP = 'usr_r_cap';
    await member(CAP, 'editor');
    const wf = await insertWorkflow(db.pool, { workspaceId: 'ws_r_a' });
    const prj = await db.pool.query<{ project_id: string }>(
      `SELECT project_id FROM workflows WHERE id = $1`,
      [wf],
    );
    const project = prj.rows[0]?.project_id ?? '';
    await db.pool.query(
      `INSERT INTO project_grants (workspace_id, project_id, user_id, role, created_by)
       VALUES ('ws_r_a', $1, $2, 'viewer', $3)`,
      [project, CAP, OWN],
    );
    expect(await orgs.removeMember(ADM, 'org_r', CAP)).toBe('done');
    expect(await orgs.undoRemoval(ADM, 'org_r', CAP)).toBe('done');
    const caps = await db.pool.query(
      `SELECT project_id, role, created_by FROM project_grants WHERE user_id = $1`,
      [CAP],
    );
    expect(caps.rows).toEqual([{ project_id: project, role: 'viewer', created_by: OWN }]);
  });

  it('REQ-733: undo puts back the workflow grants the removal took', async () => {
    const GRA = 'usr_r_gra';
    await member(GRA, 'viewer');
    const wf = await insertWorkflow(db.pool, { workspaceId: 'ws_r_a' });
    const gone = await insertWorkflow(db.pool, { workspaceId: 'ws_r_a', status: 'draft' });
    await db.pool.query(
      `INSERT INTO workflow_grants (workspace_id, workflow_id, user_id, role)
       VALUES ('ws_r_a', $1, $3, 'approver'), ('ws_r_a', $2, $3, 'editor')`,
      [wf, gone, GRA],
    );
    expect(await orgs.removeMember(ADM, 'org_r', GRA)).toBe('done');
    // A workflow deleted meanwhile is skipped.
    await db.pool.query(`DELETE FROM workflows WHERE id = $1`, [gone]);
    expect(await orgs.undoRemoval(ADM, 'org_r', GRA)).toBe('done');
    const grants = await db.pool.query(
      `SELECT workflow_id, role FROM workflow_grants WHERE user_id = $1`,
      [GRA],
    );
    expect(grants.rows).toEqual([{ workflow_id: wf, role: 'approver' }]);
  });

  it('REQ-733: an undo names the removal it reverses, and an older one cannot reverse a newer removal', async () => {
    const TWI = 'usr_r_twi';
    await member(TWI, 'editor');
    expect(await orgs.removeMember(ADM, 'org_r', TWI, 'rmv_r_first')).toBe('done');
    // Back by invite as a viewer, then removed again by another admin.
    await rejoin(TWI, 'viewer');
    expect(await orgs.removeMember(OWN, 'org_r', TWI, 'rmv_r_second')).toBe('done');
    expect(await orgs.undoRemoval(ADM, 'org_r', TWI, 'rmv_r_first')).toBe('not_found');
    expect(await orgs.undoRemoval(ADM, 'org_r', TWI, 'rmv_r_other')).toBe('not_found');
    expect(await orgs.undoRemoval(ADM, 'org_r', TWI, 'rmv_r_second')).toBe('done');
    const ws = await db.pool.query(`SELECT role FROM workspace_memberships WHERE user_id = $1`, [
      TWI,
    ]);
    expect(ws.rows).toEqual([{ role: 'viewer' }]);
  });

  it('REQ-733: a rejoin since the removal stales it, so a later workspace removal cannot bring back the org role', async () => {
    const ARI = 'usr_r_ari';
    await db.pool.query(`INSERT INTO users (id, email) VALUES ($1, $1 || '@example.com')`, [ARI]);
    await db.pool.query(
      `INSERT INTO org_memberships (user_id, org_id, role) VALUES ($1, 'org_r', 'admin')`,
      [ARI],
    );
    await db.pool.query(
      `INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ('ws_r_a', $1, 'admin')`,
      [ARI],
    );
    expect(await orgs.removeMember(OWN, 'org_r', ARI, 'rmv_r_ari')).toBe('done');
    // Added back to one workspace only, then removed from it there.
    await db.pool.query(
      `INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES ('ws_r_b', $1, 'viewer')`,
      [ARI],
    );
    expect(await orgs.undoRemoval(ADM, 'org_r', ARI)).toBe('already_member');
    await db.pool.query(`DELETE FROM workspace_memberships WHERE user_id = $1`, [ARI]);
    expect(await orgs.undoRemoval(ADM, 'org_r', ARI, 'rmv_r_ari')).toBe('not_found');
    expect(await orgs.undoRemoval(ADM, 'org_r', ARI)).toBe('not_found');
    expect(await rolesOf(ARI)).toEqual({ org: null, ws: null });
  });

  it('REQ-733: an org admin lowering a workspace role revokes the keys beyond the new role', async () => {
    const DEM = 'usr_r_dem';
    await member(DEM, 'admin');
    await key('key_r_dem_admin', DEM, ['settings:manage'], 'rly_test_remkey13');
    await key('key_r_dem_read', DEM, ['workflows:read'], 'rly_test_remkey14');
    expect(
      await orgs.updateMember(ADM, 'org_r', DEM, {
        workspaces: [
          { workspaceId: 'ws_r_a', role: 'viewer', revokeKeyScopes: ['settings:manage'] },
        ],
      }),
    ).toBe('done');
    expect(await revoked('key_r_dem_admin')).toBe(true);
    expect(await revoked('key_r_dem_read')).toBe(false);
  });

  it("REQ-733: a stalled gate counts only others whose workflow role lets them decide, and not the run's starter when self-approval is off", async () => {
    await db.pool.query(`
      INSERT INTO users (id, email) VALUES ('usr_ri_tgt', 'ri_tgt@example.com'),
        ('usr_ri_vwr', 'ri_vwr@example.com'), ('usr_ri_cap', 'ri_cap@example.com'),
        ('usr_ri_grt', 'ri_grt@example.com'), ('usr_ri_str', 'ri_str@example.com');
      INSERT INTO org_memberships (user_id, org_id, role) VALUES ('usr_ri_tgt', 'org_r', 'member');
      INSERT INTO workspace_memberships (workspace_id, user_id, role) VALUES
        ('ws_r_a', 'usr_ri_tgt', 'approver'), ('ws_r_a', 'usr_ri_vwr', 'viewer'),
        ('ws_r_a', 'usr_ri_cap', 'approver'), ('ws_r_a', 'usr_ri_grt', 'viewer'),
        ('ws_r_a', 'usr_ri_str', 'approver');
    `);
    const wf = await insertWorkflow(db.pool, { workspaceId: 'ws_r_a' });
    // A viewer cap on the workflow's project, and a grant that lifts a viewer on the workflow.
    await db.pool.query(
      `INSERT INTO project_grants (workspace_id, project_id, user_id, role, created_by)
       SELECT 'ws_r_a', project_id, 'usr_ri_cap', 'viewer', $2 FROM workflows WHERE id = $1`,
      [wf, OWN],
    );
    await db.pool.query(
      `INSERT INTO workflow_grants (workspace_id, workflow_id, user_id, role)
       VALUES ('ws_r_a', $1, 'usr_ri_grt', 'approver')`,
      [wf],
    );
    await gate(wf, 'viewer_only', 1, ['usr_ri_tgt', 'usr_ri_vwr']);
    await gate(wf, 'capped', 1, ['usr_ri_tgt', 'usr_ri_cap']);
    await gate(wf, 'granted', 1, ['usr_ri_tgt', 'usr_ri_grt']);
    const started = await gate(wf, 'starter', 1, ['usr_ri_tgt', 'usr_ri_str']);
    await db.pool.query(
      `UPDATE runs SET triggered_by_user_id = 'usr_ri_str'
        WHERE id = (SELECT run_id FROM approvals WHERE id = $1)`,
      [started],
    );
    expect(await orgs.removalImpact(ADM, 'org_r', 'usr_ri_tgt')).toMatchObject({
      approvalsNamed: 4,
      approvalsStalled: 2,
    });
    expect(await orgs.removalImpact(ADM, 'org_r', 'usr_ri_tgt', true)).toMatchObject({
      approvalsNamed: 4,
      approvalsStalled: 3,
    });
    // The signature older api pods call still answers, with self-approval allowed.
    const old = await apiPool.query(
      'SELECT approvals_stalled FROM relay_org_member_removal_impact($1, $2, $3)',
      [ADM, 'org_r', 'usr_ri_tgt'],
    );
    expect(old.rows).toEqual([{ approvals_stalled: 2 }]);
  });
});
