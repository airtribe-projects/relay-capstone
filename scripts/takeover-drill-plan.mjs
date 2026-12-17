// Pure helpers for scripts/takeover-drill.mjs (REQ-575), so the arithmetic is unit tested.

/** Parses "20000:5000,10000:2500" into lease/heartbeat pairs, refusing what the worker refuses. */
export function parseArms(text) {
  return text.split(',').map((pair) => {
    const match = /^(\d+):(\d+)$/.exec(pair.trim());
    if (!match) throw new Error(`arm "${pair}" is not lease_ms:heartbeat_ms`);
    const leaseMs = Number(match[1]);
    const heartbeatMs = Number(match[2]);
    if (leaseMs < 1_000) throw new Error(`arm "${pair}": the lease must be at least 1000 ms`);
    // The worker's own config check: a heartbeat must land at least twice per lease.
    if (heartbeatMs >= leaseMs / 2)
      throw new Error(`arm "${pair}": the heartbeat must be below half the lease`);
    return { leaseMs, heartbeatMs };
  });
}

/** Nearest-rank percentile of a non-empty list of numbers. */
export function percentile(values, p) {
  if (values.length === 0) throw new Error('no values');
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((p / 100) * sorted.length));
  return sorted[rank - 1];
}

/**
 * One kill's timings, all from the moment the kill was issued: the takeover is when a poll first
 * saw the run claimed again (an upper bound; `takeoverMinMs` is the last poll that hadn't), and
 * the time left is the dead worker's lease from that same moment.
 */
export function trialOf({ expiresAt, killedAt, lastMissAt, seenAt }) {
  return {
    takeoverMs: seenAt - killedAt,
    leftMs: expiresAt - killedAt,
    takeoverMinMs: Math.max(0, lastMissAt - killedAt),
  };
}

/**
 * One arm's takeover summary. Each trial is the time from the kill to the dead worker's run
 * holding a new lease, plus how much of the old lease was left when the kill landed.
 */
export function summarize(trials) {
  const takeover = trials.map((t) => t.takeoverMs);
  // What the lease costs beyond its own remaining time: the next poll and the claim itself.
  const overhead = trials.map((t) => t.takeoverMs - Math.max(0, t.leftMs));
  return {
    trials: trials.length,
    p50Ms: percentile(takeover, 50),
    maxMs: Math.max(...takeover),
    overheadMaxMs: Math.max(...overhead),
  };
}

export const HANDED_BACK = 'run released after a database failure';
export const LEASE_LOST = 'lease lost';

/**
 * A worker's `docker logs` result as warn-or-worse counts by message, plus the per-lease causes a
 * reclaim can be traced to. A read that failed throws: an empty log is not the same as no causes.
 */
export function logEvidence(out) {
  if (out.error) throw new Error(`docker logs failed: ${out.error.message}`, { cause: out.error });
  if (out.status !== 0)
    throw new Error(`docker logs exited ${String(out.status ?? out.signal)}: ${out.stderr.trim()}`);
  const counts = {};
  const causes = [];
  for (const line of `${out.stdout}\n${out.stderr}`.split('\n')) {
    if (!line.startsWith('{')) continue;
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue; // a line cut by the log driver says nothing about a cause
    }
    if (typeof entry?.msg !== 'string' || typeof entry.level !== 'number') continue;
    if (entry.level >= 40) counts[entry.msg] = (counts[entry.msg] ?? 0) + 1;
    if (
      (entry.msg === HANDED_BACK || entry.msg === LEASE_LOST) &&
      typeof entry.run_id === 'string' &&
      entry.lease_version !== undefined
    )
      causes.push({
        run_id: entry.run_id,
        lease_version: String(entry.lease_version),
        msg: entry.msg,
      });
  }
  return { counts, causes };
}

/**
 * Reclaims of runs whose worker was alive, split by the cause the worker logged for that lease:
 * a database-failure hand-back (REQ-646), or a lease lost to another worker after it lapsed. A
 * reclaim with neither is unclassified: a hand-back whose commit reply was lost logs no hand-back.
 */
export function reclaimsOf(rows, causes) {
  const leases = (runId, msg) =>
    new Set(causes.filter((c) => c.run_id === runId && c.msg === msg).map((c) => c.lease_version))
      .size;
  const out = { total: 0, handedBack: 0, leaseLapsed: 0, unclassified: 0 };
  for (const row of rows) {
    const handed = Math.min(row.reclaim_count, leases(row.run_id, HANDED_BACK));
    const lapsed = Math.min(row.reclaim_count - handed, leases(row.run_id, LEASE_LOST));
    out.total += row.reclaim_count;
    out.handedBack += handed;
    out.leaseLapsed += lapsed;
    out.unclassified += row.reclaim_count - handed - lapsed;
  }
  return out;
}

/** Runs every action even when an earlier one fails; returns the failures in order. */
export async function attemptAll(actions) {
  const errors = [];
  for (const action of actions) {
    try {
      await action();
    } catch (error) {
      errors.push(error instanceof Error ? error : new Error(String(error)));
    }
  }
  return errors;
}
