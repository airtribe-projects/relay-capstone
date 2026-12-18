import type { PingOutcome } from '@relay/db';
import type { Logger } from '../observability/logger.js';
import { fail, ok, type Result } from './result.js';

/** Shared with main.ts: set when the drain starts, before fastify.close() (REQ-073). */
export interface DrainState {
  draining: boolean;
  /** Set while the single-mode org check waits on the database (REQ-783), cleared when it passes. */
  orgCheckPending?: boolean;
}

export interface ReadinessService {
  check(log: Logger): Promise<Result<'ready'>>;
}

type CheckOutcome = PingOutcome | { readonly ok: false; readonly reason: 'timeout' };

export function createReadinessService(deps: {
  readonly state: DrainState;
  /** Settles when the query does, never earlier. */
  readonly ping: () => Promise<PingOutcome>;
  readonly timeoutMs: number;
}): ReadinessService {
  // One query in flight at a time, held until the query itself settles (not until a caller's
  // deadline), so a slow database costs the probes one pool connection however often they come.
  let inFlight: Promise<PingOutcome> | null = null;
  const query = (): Promise<PingOutcome> => {
    inFlight ??= deps.ping().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
  const withDeadline = async (): Promise<CheckOutcome> => {
    let timer: NodeJS.Timeout | undefined;
    const timedOut = new Promise<CheckOutcome>((resolve) => {
      timer = setTimeout(() => {
        resolve({ ok: false, reason: 'timeout' });
      }, deps.timeoutMs);
    });
    try {
      return await Promise.race([query(), timedOut]);
    } finally {
      clearTimeout(timer);
    }
  };
  // A function, not a property read, so the check after the await is not narrowed away.
  const draining = (): boolean => deps.state.draining;
  return {
    async check(log) {
      if (draining()) return fail('draining', 'The api is shutting down');
      const res = await withDeadline();
      // The drain may have started while the ping was out; from then on the answer is draining.
      if (draining()) return fail('draining', 'The api is shutting down');
      // A ping can answer before the deferred org check does, and that check may still refuse.
      if (res.ok && deps.state.orgCheckPending === true) {
        return fail('database_unavailable', 'The startup org check has not passed yet');
      }
      if (res.ok) return ok('ready');
      log.warn(res.reason === 'error' ? { err: res.cause } : { reason: res.reason }, 'not ready');
      return fail('database_unavailable', 'The database is unavailable');
    },
  };
}
