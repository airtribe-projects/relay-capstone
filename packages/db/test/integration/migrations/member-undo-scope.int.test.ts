import { readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate, MIGRATIONS_DIR } from '@relay/db';
import { createTestDatabase, type TestDatabase } from '../../../../../test/harness/test-db.js';

const MIGRATION = '0222_member_undo_scope';
const before = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .findIndex((f) => f.startsWith(MIGRATION));

let db: TestDatabase;
beforeAll(async () => {
  db = await createTestDatabase({ empty: true });
});
afterAll(async () => {
  await db.drop();
});

describe('0222 on an existing database', () => {
  it('REQ-733: a removal still open at deploy is closed, since it kept no caps or grants to put back', async () => {
    expect(before).toBeGreaterThan(0);
    await migrate({ databaseUrl: db.url, count: before });
    await db.pool.query(`
      INSERT INTO users (id, email) VALUES ('usr_m_open', 'open@example.com'),
                                           ('usr_m_done', 'done@example.com');
      INSERT INTO org_member_removals (id, org_id, user_id, org_role, org_joined_at,
                                       workspace_roles, closed_at)
      VALUES ('rmv_m_open', 'org_default', 'usr_m_open', 'member', now(), '[]', NULL),
             ('rmv_m_done', 'org_default', 'usr_m_done', 'member', now(), '[]',
              '2026-12-01T00:00:00Z');
    `);
    expect(await migrate({ databaseUrl: db.url, count: 1 })).toEqual([MIGRATION]);
    const rows = await db.pool.query<{ id: string; closed: string | null }>(
      `SELECT id, closed_at::text AS closed FROM org_member_removals ORDER BY id`,
    );
    expect(rows.rows.map((r) => r.id)).toEqual(['rmv_m_done', 'rmv_m_open']);
    expect(rows.rows[0]?.closed).toMatch(/^2026-12-01/);
    expect(rows.rows[1]?.closed).not.toBeNull();
  });
});
