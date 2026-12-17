import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import type { PendingMeterReport } from '@relay/db';
import type { Logger } from '../../../src/observability/logger.js';
import {
  createMeterReporter,
  METER_LOOKBACK_DAYS,
  type MeterGateway,
} from '../../../src/services/meter-report-service.js';

const log = pino({ level: 'silent' });
/** Stands for an error the gateway says proves Stripe stored nothing (a 4xx refusal). */
class Refused extends Error {}
const row = (over: Partial<PendingMeterReport> = {}): PendingMeterReport => ({
  orgId: 'org_a',
  day: '2026-12-08',
  meter: 'runs',
  value: 12,
  customerId: 'cus_A',
  ...over,
});

function setup(
  pending: PendingMeterReport[],
  fail: (r: PendingMeterReport) => boolean | Error = () => false,
  opts: {
    /** Counters whose first send is past Stripe's dedupe window. */
    readonly lapsed?: readonly PendingMeterReport[];
    readonly logger?: Logger;
  } = {},
) {
  const sent: Parameters<MeterGateway['sendMeterEvent']>[0][] = [];
  const recorded: PendingMeterReport[] = [];
  const attempted: PendingMeterReport[] = [];
  const cleared: PendingMeterReport[] = [];
  // Counters with a send on record, as stripe_meter_attempts holds them.
  const onRecord = new Set<PendingMeterReport>();
  const asked: { since: string; meters: readonly string[] }[] = [];
  const reporter = createMeterReporter({
    reports: {
      attempt: (r) => {
        attempted.push(r);
        if ((opts.lapsed ?? []).includes(r)) return Promise.resolve('expired');
        const first = !onRecord.has(r);
        onRecord.add(r);
        return Promise.resolve(first ? 'first' : 'again');
      },
      clearAttempt: (r) => {
        cleared.push(r);
        onRecord.delete(r);
        return Promise.resolve();
      },
      unresolved: () => Promise.resolve(opts.lapsed ?? []),
      pending: (since, meters, _limit, after) => {
        asked.push({ since, meters });
        const start = after === undefined ? 0 : pending.findIndex((p) => p === after) + 1;
        return Promise.resolve(
          pending
            .slice(start)
            .filter((p) => meters.includes(p.meter) && !recorded.some((r) => r === p))
            .slice(0, 2),
        );
      },
      reported: (r) => {
        recorded.push(r);
        return Promise.resolve(true);
      },
    },
    gateway: {
      sendMeterEvent: (event) => {
        const source = pending.find(
          (p) => `relay-${p.orgId}-${p.day}-${p.meter}` === event.identifier,
        );
        const failed = source === undefined ? false : fail(source);
        if (failed instanceof Error) return Promise.reject(failed);
        if (failed) return Promise.reject(new Error('stripe 500'));
        sent.push(event);
        return Promise.resolve();
      },
      tookNothing: (err) => err instanceof Refused,
    },
    events: { runs: 'relay_runs', ai_spend_micros: 'relay_ai_spend' },
    log: opts.logger ?? log,
    now: () => new Date('2026-12-10T05:00:00Z'),
  });
  return { reporter, sent, recorded, attempted, cleared, onRecord, asked };
}

describe('Stripe meter reporter (REQ-772)', () => {
  it('REQ-772: each counter is sent once with its (org, day, meter) identifier at the day end, then recorded', async () => {
    const a = row();
    const b = row({ meter: 'ai_spend_micros', value: 4_500 });
    const { reporter, sent, recorded, asked } = setup([a, b]);
    expect(await reporter.pass()).toEqual({ sent: 2, failed: 0 });
    expect(sent).toEqual([
      {
        eventName: 'relay_runs',
        customerId: 'cus_A',
        value: 12,
        timestamp: Date.parse('2026-12-08T23:59:59Z') / 1000,
        identifier: 'relay-org_a-2026-12-08-runs',
      },
      expect.objectContaining({ eventName: 'relay_ai_spend', value: 4_500 }),
    ]);
    expect(recorded).toEqual([a, b]);
    expect(METER_LOOKBACK_DAYS).toBe(30);
    expect(asked[0]).toEqual({ since: '2026-11-10', meters: ['runs', 'ai_spend_micros'] });
    expect(await reporter.pass()).toEqual({ sent: 0, failed: 0 });
  });

  it("REQ-772: a failed send is not recorded, doesn't stop the others, and is retried next pass", async () => {
    const bad = row({ orgId: 'org_b', customerId: 'cus_B' });
    const good = row();
    let failing = true;
    const { reporter, recorded } = setup([bad, good], (r) => failing && r === bad);
    expect(await reporter.pass()).toEqual({ sent: 1, failed: 1 });
    expect(recorded).toEqual([good]);
    failing = false;
    expect(await reporter.pass()).toEqual({ sent: 1, failed: 0 });
    expect(recorded).toEqual([good, bad]);
  });

  it('REQ-772: counters Stripe keeps refusing are passed over, not re-read, so the rest still go', async () => {
    const stuck = [row({ orgId: 'org_x1' }), row({ orgId: 'org_x2' }), row({ orgId: 'org_x3' })];
    const healthy = row({ orgId: 'org_z' });
    const { reporter, recorded } = setup([...stuck, healthy], (r) => stuck.includes(r));
    expect(await reporter.pass()).toEqual({ sent: 1, failed: 3 });
    expect(recorded).toEqual([healthy]);
  });

  it('REQ-772: a pass that stops at its cap resumes after it next time, then wraps to the start', async () => {
    const stuck = Array.from({ length: 1_001 }, (_, i) => row({ orgId: `org_s${String(i)}` }));
    const healthy = row({ orgId: 'org_z' });
    const { reporter, recorded, attempted } = setup([...stuck, healthy], (r) => stuck.includes(r));
    expect(await reporter.pass()).toEqual({ sent: 0, failed: 1_000 });
    expect(await reporter.pass()).toEqual({ sent: 1, failed: 999 });
    expect(recorded).toEqual([healthy]);
    // The second pass took the last stuck counter, the healthy one, then the first again.
    expect(attempted.slice(1_000, 1_003)).toEqual([stuck[1_000], healthy, stuck[0]]);
  });

  it("REQ-772: each send is recorded as attempted first; one past Stripe's dedupe window is not sent again and is logged for reconciling", async () => {
    const lapsed = row({ orgId: 'org_l' });
    const fresh = row();
    const errors: unknown[] = [];
    const logger = pino(
      { level: 'error' },
      { write: (line: string) => errors.push(JSON.parse(line)) },
    );
    const { reporter, sent, recorded, attempted } = setup([lapsed, fresh], () => false, {
      lapsed: [lapsed],
      logger,
    });
    expect(await reporter.pass()).toEqual({ sent: 1, failed: 1 });
    expect(attempted).toEqual([lapsed, fresh]);
    expect(sent.map((e) => e.identifier)).toEqual(['relay-org_a-2026-12-08-runs']);
    expect(recorded).toEqual([fresh]);
    expect(errors).toContainEqual(
      expect.objectContaining({
        msg: 'stripe meter events need reconciling',
        unresolved: [{ org_id: 'org_l', day: '2026-12-08', meter: 'runs' }],
      }),
    );
  });

  it('REQ-772: a first send Stripe refused outright is forgotten, so no dedupe clock runs for it', async () => {
    const refused = row({ orgId: 'org_r' });
    const { reporter, cleared, onRecord, recorded } = setup([refused], () => new Refused('400'));
    expect(await reporter.pass()).toEqual({ sent: 0, failed: 1 });
    expect(cleared).toEqual([refused]);
    expect(onRecord.has(refused)).toBe(false);
    expect(recorded).toEqual([]);
  });

  it('REQ-772: an unclear outcome (a timeout or a 5xx) keeps the clock, and so does a refusal after one', async () => {
    const unclear = row({ orgId: 'org_u' });
    let next: Error = new Error('timeout');
    const { reporter, cleared, onRecord } = setup([unclear], () => next);
    expect(await reporter.pass()).toEqual({ sent: 0, failed: 1 });
    expect(cleared).toEqual([]);
    expect(onRecord.has(unclear)).toBe(true);
    // Stripe may hold the first send, so a later refusal of a retry proves nothing about it.
    next = new Refused('429');
    expect(await reporter.pass()).toEqual({ sent: 0, failed: 1 });
    expect(cleared).toEqual([]);
    expect(onRecord.has(unclear)).toBe(true);
  });

  it('REQ-772: with no meter mapped nothing is read or sent', async () => {
    const reporter = createMeterReporter({
      reports: {
        attempt: () => Promise.reject(new Error('attempt')),
        clearAttempt: () => Promise.reject(new Error('clear')),
        unresolved: () => Promise.reject(new Error('unresolved')),
        pending: () => Promise.reject(new Error('read')),
        reported: () => Promise.reject(new Error('write')),
      },
      gateway: {
        sendMeterEvent: () => Promise.reject(new Error('send')),
        tookNothing: () => false,
      },
      events: {},
      log,
    });
    expect(await reporter.pass()).toEqual({ sent: 0, failed: 0 });
  });
});
