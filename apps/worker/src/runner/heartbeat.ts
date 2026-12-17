import type { Lease } from '@relay/engine';
import { LeaseLostError } from '@relay/engine';
import type { Logger } from '../observability/logger.js';
import type { ExclusiveOptions } from '../services/run-handler.js';
import { UnscopedWorkerError } from '../tenancy/worker-scope.js';

export interface Heartbeat {
  /**
   * Runs `fn` with no beat in flight and none starting until it settles, so a checkpoint
   * that releases the job is never raced by a beat that would read as a lost lease.
   */
  readonly exclusive: <T>(fn: () => Promise<T>, options?: ExclusiveOptions<T>) => Promise<T>;
  /** Stops beating and waits for a beat in flight. Safe to call twice. */
  stop(): Promise<void>;
}

export interface HeartbeatDeps {
  readonly beat: (lease: Lease) => Promise<void>;
  readonly onLost: (err: LeaseLostError) => void;
  readonly log: Logger;
}

/**
 * Renews the lease every `intervalMs` until stopped or the lease is lost (SAD 10). Beats start
 * on a fixed cadence, not `intervalMs` after the last one ended, and a tick that finds one
 * still queued or running skips: with each beat bounded by the interval (D-1692), a slow beat
 * delays the next attempt by at most one interval.
 *
 * D-3425: if no beat renews for `lease.leaseMs - intervalMs`, counted from the start of the
 * last beat that did, the lease is treated as lost: `onLost` fires so the run is aborted
 * before another worker can reclaim it. The first deadline counts from this call, a little
 * after the claim's renew; the one-interval margin covers that gap. Only beats count as
 * renews; a checkpoint inside `exclusive` may not, so it never moves the deadline.
 */
export function startHeartbeat(lease: Lease, intervalMs: number, deps: HeartbeatDeps): Heartbeat {
  let stopped = false;
  // A function, not the variable: the checker would narrow `stopped` across the awaits.
  const isStopped = (): boolean => stopped;
  let pending = false;
  // The database sets the expiry after the beat was sent, so its start is the safe origin.
  let renewedAt = Date.now();
  // One interval of margin: config keeps it under half the lease, so a retry beat always
  // starts before the deadline, and it leaves time for the executor to see the abort.
  const deadlineMs = Math.max(0, lease.leaseMs - intervalMs);
  let lastErr: unknown;
  // One chain: beats and exclusive sections run one after another, never at once.
  let chain: Promise<unknown> = Promise.resolve();

  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = chain.then(fn, fn);
    chain = next.catch(() => undefined);
    return next;
  };

  const tick = (): void => {
    if (stopped || pending) return;
    pending = true;
    void enqueue(async () => {
      if (stopped) return;
      const startedAt = Date.now();
      try {
        await deps.beat(lease);
        // The deadline may have fired while this beat was in flight; that stop is final.
        if (isStopped()) return;
        renewedAt = startedAt;
        lastErr = undefined;
        armDeadline();
      } catch (err) {
        lastErr = err;
        if (err instanceof LeaseLostError) {
          halt();
          deps.onLost(err);
          return;
        }
        if (err instanceof UnscopedWorkerError) {
          // A bug, not a blip: retrying can't fix it, so say so loudly every beat.
          deps.log.error({ err }, 'heartbeat ran with no workspace scope');
          return;
        }
        // A database blip: keep trying. If it outlasts the deadline, the run stops as if lost.
        deps.log.warn({ err }, 'heartbeat failed');
      }
    }).finally(() => {
      pending = false;
    });
  };

  const halt = (): void => {
    stopped = true;
    clearInterval(timer);
    clearTimeout(deadline);
  };

  const expire = (): void => {
    if (stopped) return;
    halt();
    deps.log.warn(
      { err: lastErr, since_renew_ms: Date.now() - renewedAt, lease_ms: lease.leaseMs },
      'lease deadline passed with no renew; stopping the run',
    );
    deps.onLost(new LeaseLostError(lease.runId, lease.leaseVersion, { cause: lastErr }));
  };

  const armDeadline = (): void => {
    clearTimeout(deadline);
    deadline = setTimeout(expire, Math.max(0, renewedAt + deadlineMs - Date.now()));
  };

  const timer = setInterval(tick, intervalMs);
  let deadline: ReturnType<typeof setTimeout> | undefined;
  armDeadline();

  return {
    exclusive: (fn, options) =>
      enqueue(async () => {
        const result = await fn();
        // Set inside the chain, so a beat queued behind this sees it and skips.
        const final = options?.final;
        if (final === true || (typeof final === 'function' && final(result))) halt();
        return result;
      }),
    async stop() {
      halt();
      await chain;
    },
  };
}
