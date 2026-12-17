import { describe, expect, it } from 'vitest';
import {
  attemptAll,
  logEvidence,
  parseArms,
  percentile,
  reclaimsOf,
  summarize,
  trialOf,
} from '../../../scripts/takeover-drill-plan.mjs';

const HANDED_BACK = 'run released after a database failure';
const LEASE_LOST = 'lease lost';

describe('takeover drill', () => {
  it('REQ-575: reads lease arms and refuses what the worker would refuse', () => {
    expect(parseArms('20000:5000, 10000:2500')).toEqual([
      { leaseMs: 20_000, heartbeatMs: 5_000 },
      { leaseMs: 10_000, heartbeatMs: 2_500 },
    ]);
    expect(() => parseArms('10000:5000')).toThrow(/below half the lease/);
    expect(() => parseArms('500:100')).toThrow(/at least 1000 ms/);
    expect(() => parseArms('10s:2s')).toThrow(/lease_ms:heartbeat_ms/);
  });

  it('REQ-575: summarizes takeover times against what the lease had left', () => {
    expect(percentile([3, 1, 2, 4], 50)).toBe(2);
    expect(percentile([5], 99)).toBe(5);
    expect(() => percentile([], 50)).toThrow('no values');
    expect(
      summarize([
        { takeoverMs: 9_800, leftMs: 9_500 },
        { takeoverMs: 9_200, leftMs: 9_100 },
        // A lease already past due when the kill landed costs only the poll.
        { takeoverMs: 400, leftMs: -50 },
      ]),
    ).toEqual({ trials: 3, p50Ms: 9_200, maxMs: 9_800, overheadMaxMs: 400 });
  });

  it('REQ-575: counts only reclaims a database-failure hand-back does not explain as lease lapses', () => {
    const rows = [
      { run_id: 'run_a', reclaim_count: 0 },
      { run_id: 'run_b', reclaim_count: 1 },
      { run_id: 'run_c', reclaim_count: 2 },
    ];
    const causes = [
      { run_id: 'run_b', lease_version: '4', msg: HANDED_BACK },
      // The heartbeat and the checkpoint can both report one lost lease: it counts once.
      { run_id: 'run_c', lease_version: '7', msg: LEASE_LOST },
      { run_id: 'run_c', lease_version: '7', msg: LEASE_LOST },
      { run_id: 'run_c', lease_version: '9', msg: LEASE_LOST },
    ];
    expect(reclaimsOf(rows, causes)).toEqual({
      total: 3,
      handedBack: 1,
      leaseLapsed: 2,
      unclassified: 0,
    });
    expect(reclaimsOf(rows.slice(0, 1), [])).toEqual({
      total: 0,
      handedBack: 0,
      leaseLapsed: 0,
      unclassified: 0,
    });
  });

  it('REQ-575: a reclaim with no logged cause is unclassified, not a lease lapse', () => {
    // A hand-back whose commit reply was lost logs only that the lease was already gone.
    const rows = [{ run_id: 'run_a', reclaim_count: 1 }];
    const causes = [
      { run_id: 'run_a', lease_version: '3', msg: 'lease already gone after a database failure' },
    ];
    expect(reclaimsOf(rows, causes)).toEqual({
      total: 1,
      handedBack: 0,
      leaseLapsed: 0,
      unclassified: 1,
    });
  });

  it('REQ-575: a worker log that docker could not read fails the measurement', () => {
    const line = (msg: string, level = 40) =>
      JSON.stringify({ level, msg, run_id: 'run_a', lease_version: '2' });
    const ok = {
      status: 0,
      stdout: `${line(HANDED_BACK)}\nplain text\n`,
      stderr: line(LEASE_LOST),
    };
    expect(logEvidence(ok)).toEqual({
      counts: { [HANDED_BACK]: 1, [LEASE_LOST]: 1 },
      causes: [
        { run_id: 'run_a', lease_version: '2', msg: HANDED_BACK },
        { run_id: 'run_a', lease_version: '2', msg: LEASE_LOST },
      ],
    });
    expect(logEvidence({ status: 0, stdout: '', stderr: '' })).toEqual({ counts: {}, causes: [] });
    expect(() => logEvidence({ status: 1, stdout: '', stderr: 'no such container' })).toThrow(
      /docker logs exited 1: no such container/,
    );
    expect(() =>
      logEvidence({
        status: null,
        stdout: '',
        stderr: '',
        error: new Error('spawnSync docker ETIMEDOUT'),
      }),
    ).toThrow(/ETIMEDOUT/);
  });

  it('REQ-575: takeover and lease left are measured from the same kill boundary', () => {
    // The lease expires at 1000; the kill is issued at 300, after a sample at 0 saw 1000 left.
    const trial = trialOf({ expiresAt: 1_000, killedAt: 300, lastMissAt: 1_020, seenAt: 1_050 });
    expect(trial).toEqual({ takeoverMs: 750, leftMs: 700, takeoverMinMs: 720 });
    expect(summarize([trial]).overheadMaxMs).toBe(50);
    // Already past due at the kill: the overhead is the time to the observation, never negative.
    const late = trialOf({ expiresAt: 100, killedAt: 300, lastMissAt: 300, seenAt: 380 });
    expect(late).toEqual({ takeoverMs: 80, leftMs: -200, takeoverMinMs: 0 });
    expect(summarize([late]).overheadMaxMs).toBe(80);
  });

  it('REQ-575: every restoration is attempted when one fails, and each failure is kept', async () => {
    const done: string[] = [];
    const errors = await attemptAll([
      () => {
        throw new Error('worker 1 update failed');
      },
      () => {
        done.push('worker 2');
        return Promise.resolve();
      },
      () => {
        done.push('postgres');
      },
    ]);
    expect(done).toEqual(['worker 2', 'postgres']);
    expect(errors.map((e) => e.message)).toEqual(['worker 1 update failed']);
  });
});
