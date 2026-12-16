import { LeaseLostError, type Lease } from '@relay/engine';
import { pino } from 'pino';
import { describe, expect, it, vi } from 'vitest';
import { startHeartbeat } from '../../../src/runner/heartbeat.js';
import { UnscopedWorkerError } from '../../../src/tenancy/worker-scope.js';

const lease: Lease = {
  runId: 'run_1',
  leaseVersion: 3,
  owner: 'w',
  leaseMs: 100,
  reclaimed: false,
};
const log = pino({ level: 'silent' });
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('heartbeat', () => {
  it('REQ-007: renews the lease on its interval until stopped', async () => {
    // Fake timers: on a loaded machine real 10 ms timers can fire late enough to miss the count.
    vi.useFakeTimers();
    let beats = 0;
    const hb = startHeartbeat(lease, 10, {
      beat: () => {
        beats += 1;
        return Promise.resolve();
      },
      onLost: () => undefined,
      log,
    });
    try {
      await vi.advanceTimersByTimeAsync(65);
      await hb.stop();
      const after = beats;
      expect(after).toBe(6);
      await vi.advanceTimersByTimeAsync(40);
      expect(beats).toBe(after);
    } finally {
      vi.useRealTimers();
    }
  });

  it('REQ-575: beats keep a fixed cadence, so a slow one delays the next by at most one interval', async () => {
    vi.useFakeTimers();
    const starts: number[] = [];
    const t0 = Date.now();
    const hb = startHeartbeat(lease, 10, {
      // The first beat hangs for 15 ms; the rest answer at once.
      beat: () => {
        starts.push(Date.now() - t0);
        return starts.length === 1 ? tick(15).then(() => undefined) : Promise.resolve();
      },
      onLost: () => undefined,
      log,
    });
    try {
      await vi.advanceTimersByTimeAsync(41);
      await hb.stop();
      // 10 hangs to 25; the tick at 20 finds it running and skips; 30 and 40 beat on time.
      expect(starts).toEqual([10, 30, 40]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('REQ-104: a lost lease stops the beat and reports it once', async () => {
    const lost: LeaseLostError[] = [];
    let beats = 0;
    const hb = startHeartbeat(lease, 5, {
      beat: () => {
        beats += 1;
        return Promise.reject(new LeaseLostError(lease.runId, lease.leaseVersion));
      },
      onLost: (e) => lost.push(e),
      log,
    });
    await tick(50);
    expect(beats).toBe(1);
    expect(lost).toHaveLength(1);
    await hb.stop();
  });

  it('REQ-065: a database error does not stop the beat', async () => {
    let beats = 0;
    const hb = startHeartbeat(lease, 5, {
      beat: () => {
        beats += 1;
        return beats === 1 ? Promise.reject(new Error('connection reset')) : Promise.resolve();
      },
      onLost: () => undefined,
      log,
    });
    await tick(40);
    await hb.stop();
    expect(beats).toBeGreaterThanOrEqual(2);
  });

  it('REQ-065: no beat runs while an exclusive checkpoint is open', async () => {
    const events: string[] = [];
    const hb = startHeartbeat(lease, 2, {
      beat: () => {
        events.push('beat');
        return Promise.resolve();
      },
      onLost: () => undefined,
      log,
    });
    await tick(10);
    await hb.exclusive(async () => {
      events.push('checkpoint:start');
      await tick(30);
      events.push('checkpoint:end');
    });
    await hb.stop();
    const start = events.indexOf('checkpoint:start');
    expect(events[start + 1]).toBe('checkpoint:end');
  });
  it('REQ-065: a beat queued behind the final checkpoint does not run', async () => {
    let beats = 0;
    const lost: LeaseLostError[] = [];
    const hb = startHeartbeat(lease, 2, {
      beat: () => {
        beats += 1;
        // After the job is finished, a renew finds no leased row.
        return Promise.reject(new LeaseLostError(lease.runId, lease.leaseVersion));
      },
      onLost: (e) => lost.push(e),
      log,
    });
    await hb.exclusive(() => tick(20), { final: true });
    await tick(20);
    await hb.stop();
    expect({ beats, lost: lost.length }).toEqual({ beats: 0, lost: 0 });
  });

  it('REQ-059: a final predicate stops the beats only for the result that ends the lease', async () => {
    let beats = 0;
    const hb = startHeartbeat(lease, 2, {
      beat: () => {
        beats += 1;
        return Promise.resolve();
      },
      onLost: () => undefined,
      log,
    });
    const final = (r: { done: boolean }) => r.done;
    await hb.exclusive(() => Promise.resolve({ done: false }), { final });
    await tick(20);
    const kept = beats;
    await hb.exclusive(() => Promise.resolve({ done: true }), { final });
    const atEnd = beats;
    await tick(20);
    await hb.stop();
    expect(kept).toBeGreaterThan(0);
    expect(beats).toBe(atEnd);
  });

  it('REQ-714: a beat with no workspace scope is logged as an error, not a database blip', async () => {
    vi.useFakeTimers();
    const lines: string[] = [];
    const logged = pino(
      { level: 'warn' },
      {
        write: (line: string) => {
          lines.push(line);
        },
      },
    );
    const hb = startHeartbeat(lease, 10, {
      beat: () => Promise.reject(new UnscopedWorkerError('no scope')),
      onLost: () => undefined,
      log: logged,
    });
    try {
      await vi.advanceTimersByTimeAsync(15);
      await hb.stop();
      expect(
        lines.some((l) => /"level":50.*"msg":"heartbeat ran with no workspace scope"/.test(l)),
      ).toBe(true);
      expect(lines.some((l) => l.includes('"msg":"heartbeat failed"'))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('REQ-104: beats that keep failing abort the run before the lease can lapse', async () => {
    vi.useFakeTimers();
    let beats = 0;
    const lost: LeaseLostError[] = [];
    // Lease 100 ms, beat 10 ms: with no renew the run is stopped one interval before 100 ms.
    const hb = startHeartbeat(lease, 10, {
      beat: () => {
        beats += 1;
        return Promise.reject(new Error('connection reset'));
      },
      onLost: (e) => lost.push(e),
      log,
    });
    try {
      await vi.advanceTimersByTimeAsync(89);
      expect(lost).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(lost).toHaveLength(1);
      expect(lost[0]).toBeInstanceOf(LeaseLostError);
      const after = beats;
      await vi.advanceTimersByTimeAsync(100);
      expect({ beats, lost: lost.length }).toEqual({ beats: after, lost: 1 });
      await hb.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('REQ-104: the lease deadline runs from the start of the last beat that renewed', async () => {
    vi.useFakeTimers();
    const t0 = Date.now();
    const lost: LeaseLostError[] = [];
    // Only the beat that starts at 50 ms renews; it answers 5 ms later.
    const hb = startHeartbeat(lease, 10, {
      beat: () =>
        Date.now() - t0 === 50
          ? tick(5).then(() => undefined)
          : Promise.reject(new Error('connection reset')),
      onLost: (e) => lost.push(e),
      log,
    });
    try {
      await vi.advanceTimersByTimeAsync(139);
      expect(lost).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(1);
      expect(lost).toHaveLength(1);
      await hb.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('REQ-104: a stopped heartbeat never fires its lease deadline', async () => {
    vi.useFakeTimers();
    const lost: LeaseLostError[] = [];
    const hb = startHeartbeat(lease, 10, {
      beat: () => Promise.reject(new Error('connection reset')),
      onLost: (e) => lost.push(e),
      log,
    });
    try {
      await vi.advanceTimersByTimeAsync(30);
      await hb.stop();
      await vi.advanceTimersByTimeAsync(200);
      expect(lost).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
