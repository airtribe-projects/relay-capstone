import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDb, createSecurityAcceptanceRepository } from '@relay/db';
import { createTestDatabase, type TestDatabase } from '../../../../../test/harness/test-db.js';

let db: TestDatabase;
beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db.drop();
});

it('REQ-602: an acceptance that commits while a new one waits, already due for review, is replaced', async () => {
  const at = new Date();
  const hours = (h: number) => new Date(at.getTime() + h * 3_600_000);
  const other = await db.pool.connect();
  try {
    await other.query('BEGIN');
    await other.query(
      `INSERT INTO security_acceptances
         (id, workspace_id, code, subject, reason, review_at, accepted_by, accepted_at)
       VALUES ('acc_due', 'ws_default', 'demo_token_accepted', 'platform|||', 'old', $1, 'usr_x', $2)`,
      [hours(-1), hours(-2)],
    );
    const accepted = createSecurityAcceptanceRepository(createDb(db.pool)).accept({
      id: 'acc_new',
      code: 'demo_token_accepted',
      subject: 'platform|||',
      reason: 'new',
      reviewAt: hours(24),
      acceptedBy: 'usr_y',
      at,
    });
    for (let i = 0; ; i += 1) {
      const { rows } = await db.pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      if ((rows[0]?.n ?? 0) > 0) break;
      if (i > 200) throw new Error('the acceptance never waited on the other one');
      await new Promise((r) => setTimeout(r, 25));
    }
    await other.query('COMMIT');
    const out = await accepted;
    expect(out.kind).toBe('accepted');
    expect(out.kind === 'accepted' && out.replaced.map((r) => r.id)).toEqual(['acc_due']);
  } finally {
    other.release();
  }
  const live = await db.pool.query<{ id: string }>(
    `SELECT id FROM security_acceptances WHERE revoked_at IS NULL`,
  );
  expect(live.rows).toEqual([{ id: 'acc_new' }]);
});
