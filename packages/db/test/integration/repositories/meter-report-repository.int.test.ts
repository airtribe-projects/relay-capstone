import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, createMeterReportRepository, type MeterReportRepository } from '@relay/db';
import { createTestDatabase, type TestDatabase } from '../../../../../test/harness/test-db.js';

let db: TestDatabase;
let reports: MeterReportRepository;

beforeAll(async () => {
  db = await createTestDatabase();
  reports = createMeterReportRepository(createDb(db.pool));
  await db.pool.query(`
    INSERT INTO organizations (id, name) VALUES ('org_paid', 'Paid'), ('org_free', 'Free');
    INSERT INTO org_billing (org_id, stripe_customer_id, stripe_subscription_id, status)
      VALUES ('org_paid', 'cus_P1', 'sub_P1', 'active'), ('org_free', NULL, NULL, 'none');
    INSERT INTO org_usage_daily (org_id, day, meter, value, closed) VALUES
      ('org_paid', '2026-11-01', 'runs', 5, true),
      ('org_paid', '2026-11-01', 'steps', 40, true),
      ('org_paid', '2026-11-01', 'ai_spend_micros', 0, true),
      ('org_paid', '2026-11-02', 'runs', 7, false),
      ('org_paid', '2026-10-01', 'runs', 9, true),
      ('org_free', '2026-11-01', 'runs', 3, true)`);
});
afterAll(async () => db.drop());

describe('Stripe meter reports (REQ-772)', () => {
  it('REQ-772: only closed, non-zero counters of a Stripe customer for the asked meters since the day are pending', async () => {
    expect(await reports.pending('2026-10-15', ['runs', 'steps', 'ai_spend_micros'], 100)).toEqual([
      { orgId: 'org_paid', day: '2026-11-01', meter: 'runs', value: 5, customerId: 'cus_P1' },
      { orgId: 'org_paid', day: '2026-11-01', meter: 'steps', value: 40, customerId: 'cus_P1' },
    ]);
    expect(await reports.pending('2026-10-15', ['steps'], 100)).toHaveLength(1);
    const [one] = await reports.pending('2026-10-15', ['runs', 'steps'], 1);
    expect(one?.meter).toBe('runs');
    if (one === undefined) throw new Error('nothing pending');
    // Keyset: after the first, the next one, never the first again.
    expect(await reports.pending('2026-10-15', ['runs', 'steps'], 10, one)).toMatchObject([
      { meter: 'steps' },
    ]);
  });

  it('REQ-772: a reported counter is recorded once and is no longer pending', async () => {
    const [first] = await reports.pending('2026-10-15', ['runs'], 100);
    if (first === undefined) throw new Error('nothing pending');
    expect(await reports.reported(first)).toBe(true);
    expect(await reports.reported(first)).toBe(false);
    expect(await reports.pending('2026-10-15', ['runs'], 100)).toEqual([]);
  });

  it("REQ-772: a counter first sent longer ago than Stripe's dedupe window is held for reconciling, never sent again", async () => {
    await db.pool.query(`INSERT INTO org_usage_daily (org_id, day, meter, value, closed) VALUES
      ('org_paid', '2026-11-03', 'runs', 4, true), ('org_paid', '2026-11-04', 'runs', 6, true)`);
    const pending = await reports.pending('2026-11-03', ['runs'], 100);
    const [old, fresh] = pending;
    if (old === undefined || fresh === undefined) throw new Error('nothing pending');
    expect(await reports.attempt(old)).toBe('first');
    expect(await reports.attempt(fresh)).toBe('first');
    // Retried inside the window, the same identifier is still one Stripe event.
    expect(await reports.attempt(fresh)).toBe('again');
    expect(await reports.pending('2026-11-03', ['runs'], 100)).toEqual(pending);
    await db.pool.query(
      `UPDATE stripe_meter_attempts SET first_attempt_at = now() - interval '23 hours 1 minute'
        WHERE day = '2026-11-03'`,
    );
    expect(await reports.attempt(old)).toBe('expired');
    expect(await reports.pending('2026-11-03', ['runs'], 100)).toEqual([fresh]);
    expect(await reports.unresolved('2026-11-03')).toEqual([old]);
    // Once recorded, a counter is neither pending nor waiting to be reconciled.
    expect(await reports.reported(old)).toBe(true);
    expect(await reports.unresolved('2026-11-03')).toEqual([]);
    expect(await reports.reported(fresh)).toBe(true);
  });

  it('REQ-772: a cleared attempt leaves the counter pending with no clock, and the next send is a first one again', async () => {
    await db.pool.query(`INSERT INTO org_usage_daily (org_id, day, meter, value, closed) VALUES
      ('org_paid', '2026-11-05', 'runs', 2, true)`);
    const [refused] = await reports.pending('2026-11-05', ['runs'], 1);
    if (refused === undefined) throw new Error('nothing pending');
    expect(await reports.attempt(refused)).toBe('first');
    await db.pool.query(
      `UPDATE stripe_meter_attempts SET first_attempt_at = now() - interval '23 hours 1 minute'
        WHERE day = '2026-11-05'`,
    );
    await reports.clearAttempt(refused);
    expect(await reports.pending('2026-11-05', ['runs'], 1)).toEqual([refused]);
    expect(await reports.unresolved('2026-11-05')).toEqual([]);
    expect(await reports.attempt(refused)).toBe('first');
    expect(await reports.reported(refused)).toBe(true);
    const grants = await db.pool.query(`SELECT r.rolname AS role, f.fn,
        has_function_privilege(r.rolname, f.fn, 'EXECUTE') AS can
        FROM (VALUES ('relay_api'), ('relay_worker')) r (rolname),
             (VALUES ('relay_meter_attempt_clear(text,date,text)'), ('relay_checkout_opened(text)')) f (fn)
       ORDER BY 1, 2`);
    expect(grants.rows.map((g: { role: string; can: boolean }) => [g.role, g.can])).toEqual([
      ['relay_api', true],
      ['relay_api', true],
      ['relay_worker', false],
      ['relay_worker', false],
    ]);
  });

  it('REQ-772: the api reads the reports only through the functions; the worker can call neither', async () => {
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE relay_api');
      await client.query("SELECT set_config('relay.workspace_id', 'ws_default', true)");
      await client.query('SAVEPOINT s');
      await expect(client.query('SELECT 1 FROM stripe_meter_reports')).rejects.toMatchObject({
        code: '42501',
      });
      await client.query('ROLLBACK TO SAVEPOINT s');
      expect(
        (
          await client.query(
            `SELECT * FROM relay_meter_pending('2026-10-15', '{steps}', 10, null, null, null)`,
          )
        ).rowCount,
      ).toBe(1);
      await client.query('ROLLBACK');
      await client.query('BEGIN');
      await client.query('SET LOCAL ROLE relay_worker');
      await expect(
        client.query(
          `SELECT * FROM relay_meter_pending('2026-10-15', '{steps}', 10, null, null, null)`,
        ),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});
