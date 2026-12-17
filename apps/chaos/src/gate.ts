import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Logger } from 'pino';
import { bearerMatches, requestPath, send } from './http.js';
import { DockerError, type DockerPort } from './docker.js';

/** The label a container needs before the gate will kill it (REQ-491). */
export const CHAOS_LABEL = 'relay.chaos=allowed';

/** The labels a target must carry: the chaos label and its compose project's. */
export function targetLabels(project: string): string[] {
  return [CHAOS_LABEL, `com.docker.compose.project=${project}`];
}

/** Restart tries after a kill, each twice the last delay, the longest five minutes. */
const RESTART_ATTEMPTS = 8;
const MAX_RESTART_DELAY_MS = 300_000;

/** Kept in place of "no kill yet": the file clock reads only positive times (D-1921). */
const LONG_AGO = 1;

/** Where the time of the last kill is kept, so a restarted gate still waits out the gap. */
export interface KillClock {
  /** The last kill in ms since the epoch, or null when none is known. */
  read(): number | null;
  /** Throws when the time can't be kept; the gate then kills nothing. */
  write(at: number): void;
}

export interface GateOptions {
  readonly docker: DockerPort;
  readonly token: string;
  /**
   * Only containers of this compose project are targets. Required, so a second stack on the same
   * Docker daemon is never in reach (D-1921).
   */
  readonly project: string;
  /** Keeps the last kill's time across restarts; unset keeps it in memory only. */
  readonly killClock?: KillClock;
  /** One kill per this many ms, across every caller. */
  readonly minGapMs: number;
  /**
   * Starts a killed container again after this many ms, 0 for never. Docker counts a kill as a
   * manual stop, so no restart policy brings a worker back, and the demo would run out of them.
   */
  readonly restartAfterMs?: number;
  readonly now?: () => number;
  readonly later?: (fn: () => void, ms: number) => void;
  readonly log: Logger;
}

/**
 * The only process with the Docker socket. It answers two calls: list the labelled containers,
 * and SIGKILL one of them, at most once per `minGapMs` across all callers. Anything else is 404,
 * so a compromised controller still can't stop, start, exec into or create a container, or touch
 * one without the label. The one start it makes is its own, on the container it just killed.
 */
export function createGate(opts: GateOptions) {
  const now = opts.now ?? Date.now;
  const later =
    opts.later ??
    ((fn: () => void, ms: number) => {
      setTimeout(fn, ms).unref();
    });
  const labels = targetLabels(opts.project);
  // A time from the future (a clock moved back) counts as now, so it can't block for longer.
  const kept = opts.killClock?.read() ?? null;
  let lastKill = kept === null ? Number.NEGATIVE_INFINITY : Math.min(kept, now());

  // One kill at a time: a second call while Docker is still answering the first waits, so no
  // stale rollback can overwrite a newer kill's time.
  let inFlight = false;

  async function kill(res: ServerResponse, target: string): Promise<void> {
    // A worker's lease owner starts with its hostname, which Docker sets to the short id.
    if (!/^[0-9a-f]{12,64}$/.test(target)) {
      send(res, 400, { error: 'bad_target' });
      return;
    }
    if (inFlight) {
      send(res, 429, { error: 'too_soon' }, { 'retry-after': '1' });
      return;
    }
    const wait = lastKill + opts.minGapMs - now();
    if (wait > 0) {
      send(res, 429, { error: 'too_soon' }, { 'retry-after': String(Math.ceil(wait / 1000)) });
      return;
    }
    // Taken before the first await, so two calls in the same instant can't both pass.
    inFlight = true;
    try {
      await killOne(res, target);
    } finally {
      inFlight = false;
    }
  }

  async function killOne(res: ServerResponse, target: string): Promise<void> {
    const previous = lastKill;
    const matches = (await opts.docker.listLabelled(labels)).filter((c) => c.id.startsWith(target));
    const [only] = matches;
    if (only === undefined || matches.length > 1) {
      send(res, 404, { error: 'not_a_target' });
      return;
    }
    // The gap runs from the kill itself, not from when the call came in.
    lastKill = now();
    try {
      opts.killClock?.write(lastKill);
    } catch (err) {
      // Not kept means a restart could allow a second kill inside the gap, so none happens.
      lastKill = previous;
      opts.log.error({ err }, 'chaos gate could not keep the kill time');
      send(res, 503, { error: 'gate_state_unavailable' });
      return;
    }
    try {
      await opts.docker.kill(only.id);
    } catch (err) {
      // A timeout or 5xx may come after the signal landed, so only a container that was gone
      // gives the slot back, and anything else still gets its restart (a running one is a 304).
      if (err instanceof DockerError && err.status === 404) {
        lastKill = previous;
        // Best effort: if this write fails the kept time is only later than it should be. With
        // no earlier kill, "long ago" goes back, or a restart would wait out a gap for nothing.
        try {
          opts.killClock?.write(Number.isFinite(previous) ? previous : LONG_AGO);
        } catch (writeErr) {
          opts.log.warn({ err: writeErr }, 'chaos gate could not hand back the kill time');
        }
      } else restartLater(only);
      throw err;
    }
    opts.log.warn({ container: only.name }, 'chaos gate killed a container');
    restartLater(only);
    send(res, 200, { killed: only.name });
  }

  function restartLater(only: { id: string; name: string }, attempt = 0): void {
    const restartAfterMs = opts.restartAfterMs ?? 0;
    if (restartAfterMs <= 0) return;
    // A Docker hiccup at the moment the timer fires would otherwise leave the worker stopped
    // for good: a stopped container is no longer in the target list another kill could use.
    const delay = Math.min(restartAfterMs * 2 ** attempt, MAX_RESTART_DELAY_MS);
    later(() => {
      opts.docker.start(only.id).then(
        () => {
          opts.log.info({ container: only.name }, 'chaos gate started a killed container');
        },
        (err: unknown) => {
          const again = attempt + 1 < RESTART_ATTEMPTS;
          opts.log.error({ err, container: only.name, again }, 'chaos gate could not restart');
          if (again) restartLater(only, attempt + 1);
        },
      );
    }, delay);
  }

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = requestPath(req.url);
    if (path === null) {
      send(res, 400, { error: 'bad_request' });
      return;
    }
    try {
      if (req.method === 'GET' && path === '/health') {
        send(res, 200, { ok: true });
        return;
      }
      if (!bearerMatches(req.headers.authorization, opts.token)) {
        send(res, 401, { error: 'unauthorized' });
        return;
      }
      if (req.method === 'GET' && path === '/targets') {
        send(res, 200, { targets: await opts.docker.listLabelled(labels) });
        return;
      }
      const killPath = /^\/kill\/([^/]+)$/.exec(path);
      if (req.method === 'POST' && killPath?.[1] !== undefined) {
        await kill(res, killPath[1]);
        return;
      }
      send(res, 404, { error: 'not_found' });
    } catch (err) {
      opts.log.error({ err }, 'chaos gate call failed');
      const status = err instanceof DockerError ? err.status : 500;
      send(res, status, { error: status === 404 ? 'not_a_target' : 'docker_failed' });
    }
  };
}
