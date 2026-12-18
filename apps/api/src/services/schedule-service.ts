import type { Repositories, ScheduleRow, UnitOfWork } from '@relay/db';
import { nextFireAfter } from '@relay/engine';
import { scheduleSpec } from '../lib/schedule-spec.js';
import type { AuditSource } from '../lib/audit-source.js';
import type { Logger } from '../observability/logger.js';
import { recordAudit } from './audit.js';
import { fail, ok, type Result } from './result.js';
import type { TriggerRepositories, TriggerService } from './trigger-service.js';

/** How late a `catch_up: none` occurrence may fire before it counts as missed (REQ-233). */
export const SCHEDULE_GRACE_MS = 60_000;

/** How often each replica looks for due schedules; cron has minute granularity (REQ-233). */
export const SCHEDULER_POLL_MS = 5_000;

/** At most this many fires per poll, so one replica can't hold a backlog to itself. */
export const MAX_FIRES_PER_POLL = 25;

/** A row whose fire was refused for now waits this long, so later rows get their turn. */
export const RETRY_AFTER_SECONDS = 15;

/** The row and occurrence a fire claimed, so a hold-back after rollback touches only that one. */
interface Claimed {
  readonly workflowId: string;
  readonly occurrence: Date;
}

/** A row whose fire threw waits this long before it is claimed again. */
export const ERROR_RETRY_SECONDS = 60;

/** What one fire transaction did. */
export type FireOutcome =
  /** Nothing was due (or every due row is held by another replica). */
  | 'idle'
  /** A run was queued for the occurrence. */
  | 'fired'
  /** The occurrence already had its run; only the schedule moved on. */
  | 'duplicate'
  /** `overlap: skip` and the previous scheduled run is still live. */
  | 'skipped_overlap'
  /** `catch_up: none` and the occurrence is more than SCHEDULE_GRACE_MS late. */
  | 'missed'
  /** The trigger refused for good (e.g. 422 secret_missing); the occurrence is dropped. */
  | 'failed'
  /** A publish raced the fire; rolled back, and this row waits RETRY_AFTER_SECONDS. */
  | 'retry'
  /** The fire threw; rolled back, logged, and this row waits ERROR_RETRY_SECONDS. */
  | 'error';

export interface ScheduleView extends ScheduleRow {
  readonly paused: boolean;
}

export interface ScheduleService {
  /** Claims one due schedule and fires or skips it, all in one transaction. */
  fireNext(log: Logger): Promise<FireOutcome>;
  /**
   * At scheduler start: gives every published schedule trigger its row and removes rows whose
   * workflow no longer serves one, so a workflow published before migration 0023 or while
   * RELAY_SCHEDULES was off fires, and nothing stale does (REQ-233).
   */
  reconcile(log: Logger): Promise<{ readonly added: number; readonly removed: number }>;
  get(workflowId: string): Promise<Result<ScheduleView>>;
  /** Stops firing; the next occurrence stays as it was. Audited when it changes anything. */
  pause(workflowId: string, log: Logger, source: AuditSource): Promise<Result<ScheduleView>>;
  /** Fires again from now: occurrences missed while paused are not caught up. */
  resume(workflowId: string, log: Logger, source: AuditSource): Promise<Result<ScheduleView>>;
}

type FireRepositories = TriggerRepositories & Pick<Repositories, 'schedules'>;

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);
/** Refusals that a later poll can succeed at; anything else drops the occurrence. */
const TRANSIENT = new Set(['workflow_changed']);

/** Pause and resume change when published work runs, so they are workflow actions (REQ-215). */
const scheduleTarget = (workflowId: string) =>
  ({ area: 'workflows', targetType: 'workflow', targetId: workflowId }) as const;
const view = (row: ScheduleRow): ScheduleView => ({ ...row, paused: row.pausedAt !== null });
const noSchedule = (id: string) =>
  fail<ScheduleView>('not_found', `Workflow ${id} has no schedule`);

export function createScheduleService(deps: {
  readonly uow: UnitOfWork<FireRepositories>;
  readonly triggers: Pick<TriggerService, 'scheduledIn'>;
  /** Counts each fire outcome; absent in tests that don't read it. */
  readonly onFire?: (outcome: Exclude<FireOutcome, 'idle'>) => void;
}): ScheduleService {
  const { uow } = deps;

  interface Fired {
    readonly ok: boolean;
    readonly outcome: FireOutcome;
    readonly fields?: Readonly<Record<string, unknown>>;
    readonly runId?: string;
  }

  /** The claim, decision, run and advance: one transaction, so a crash leaves all or nothing. */
  const fireIn = (claimed: { due?: Claimed }, log: Logger): Promise<Fired> =>
    uow.transaction<Fired>(async (repos) => {
      const due = await repos.schedules.claimDue();
      if (due === null) return { ok: true, outcome: 'idle' };
      const { workflowId, nextFireAt: scheduledFor, now } = due;
      claimed.due = { workflowId, occurrence: scheduledFor };
      // Catch-up fires once: whatever else was missed, the next occurrence is after now.
      const next = nextFireAfter(due.cron, due.timezone, now);
      const fields = {
        workflow_id: workflowId,
        scheduled_for: scheduledFor.toISOString(),
        next_fire_at: next?.toISOString() ?? null,
      };
      let outcome: FireOutcome;
      let runId: string | undefined;
      if (due.catchUp === 'none' && now.getTime() - scheduledFor.getTime() > SCHEDULE_GRACE_MS) {
        outcome = 'missed';
      } else if (
        due.overlap === 'skip' &&
        // A plain read of the previous scheduled run; it is never locked (REQ-233).
        (await repos.schedules
          .previousRun(workflowId)
          .then((p) => p !== null && !TERMINAL.has(p.status)))
      ) {
        outcome = 'skipped_overlap';
      } else {
        const res = await deps.triggers.scheduledIn(repos, workflowId, scheduledFor, log);
        if (!res.ok) {
          if (TRANSIENT.has(res.error.code)) {
            return { ok: false, outcome: 'retry', fields: { ...fields, code: res.error.code } };
          }
          log.warn(
            { ...fields, code: res.error.code, message: res.error.message },
            'schedule fire refused',
          );
          outcome = 'failed';
        } else {
          outcome = res.value.replayed === true ? 'duplicate' : 'fired';
          runId = res.value.runId;
        }
      }
      await repos.schedules.advance(workflowId, next, outcome === 'fired' ? now : null);
      return { ok: true, outcome, fields, ...(runId === undefined ? {} : { runId }) };
    });

  /** Holds a row back after a rolled-back fire, so the poll moves on to the next due one. */
  const defer = (claimed: Claimed, seconds: number) =>
    uow.transaction(async (repos) => {
      await repos.schedules.deferRetry(claimed.workflowId, seconds, claimed.occurrence);
      return { ok: true as const };
    });

  return {
    async fireNext(log) {
      const claimed: { due?: Claimed } = {};
      let done: Fired;
      try {
        done = await fireIn(claimed, log);
      } catch (err) {
        if (claimed.due === undefined) throw err;
        log.error({ err, workflow_id: claimed.due.workflowId }, 'schedule fire failed');
        await defer(claimed.due, ERROR_RETRY_SECONDS);
        deps.onFire?.('error');
        return 'error';
      }
      // Logged after commit, so a line never names a run that rolled back.
      if (done.outcome === 'retry' && claimed.due !== undefined) {
        log.warn(done.fields, 'schedule fire deferred');
        await defer(claimed.due, RETRY_AFTER_SECONDS);
      } else if (done.outcome === 'fired') {
        log.info({ ...done.fields, run_id: done.runId, outcome: done.outcome }, 'schedule fired');
      } else if (done.outcome !== 'idle') {
        log.info({ ...done.fields, outcome: done.outcome }, 'schedule occurrence not run');
      }
      if (done.outcome !== 'idle') deps.onFire?.(done.outcome);
      return done.outcome;
    },

    reconcile: async (log) => {
      // A plain read of what to look at; each workflow is then settled in its own short
      // transaction under the workflow lock publish takes, re-read there, so a publish that
      // commits meanwhile is never overwritten by this snapshot.
      const seen = await uow.transaction(async (repos) => ({
        ok: true as const,
        serving: (await repos.schedules.servingSchedules()).map((s) => s.workflowId),
        existing: await repos.schedules.listWorkflowIds(),
      }));
      const existing = new Set(seen.existing);
      let added = 0;
      let removed = 0;
      for (const workflowId of [...new Set([...seen.serving, ...seen.existing])].sort()) {
        const res = await uow.transaction(async (repos) => {
          const s = await repos.schedules.lockServing(workflowId);
          if (s === null) {
            if (existing.has(workflowId)) await repos.schedules.remove(workflowId);
            return { ok: true as const, change: existing.has(workflowId) ? -1 : 0 };
          }
          const spec = scheduleSpec({
            type: 'schedule',
            cron: s.cron,
            ...(s.timezone === null ? {} : { timezone: s.timezone }),
            ...(s.overlap === null ? {} : { overlap: s.overlap }),
            ...(s.catchUp === null ? {} : { catch_up: s.catchUp }),
          });
          // A kept row keeps its next occurrence unless the cron or zone changed, so a stop
          // of the scheduler is caught up once, as after any downtime.
          const now = await repos.schedules.now();
          await repos.schedules.upsert(
            workflowId,
            spec,
            nextFireAfter(spec.cron, spec.timezone, now),
            false,
          );
          return { ok: true as const, change: existing.has(workflowId) ? 0 : 1 };
        });
        if (res.change > 0) added += 1;
        else if (res.change < 0) removed += 1;
      }
      if (added > 0 || removed > 0) log.info({ added, removed }, 'schedules reconciled');
      return { added, removed };
    },

    get: (workflowId) =>
      uow.transaction(async (repos) => {
        const row = await repos.schedules.get(workflowId);
        return row === null ? noSchedule(workflowId) : ok(view(row));
      }),

    pause: (workflowId, log, source) =>
      uow.transaction(async (repos) => {
        // Changes only an unpaused row, so of two pauses at once one is audited.
        const changed = await repos.schedules.setPaused(workflowId, true);
        const row = await repos.schedules.get(workflowId);
        if (row === null) return noSchedule(workflowId);
        if (!changed) return ok(view(row));
        await recordAudit(repos.audit, source, {
          ...scheduleTarget(workflowId),
          action: 'schedule_paused',
          summary: { next_fire_at: row.nextFireAt?.toISOString() ?? null },
        });
        log.info({ workflow_id: workflowId }, 'schedule paused');
        return ok(view(row));
      }),

    resume: (workflowId, log, source) =>
      uow.transaction(async (repos) => {
        // Locked, so a publish changing the cron can't land between this read and the write.
        const before = await repos.schedules.getForUpdate(workflowId);
        if (before === null) return noSchedule(workflowId);
        const next = nextFireAfter(before.cron, before.timezone, await repos.schedules.now());
        // Changes only a paused row, so of two resumes at once one is audited.
        const changed = await repos.schedules.setPaused(workflowId, false, next);
        const row = await repos.schedules.get(workflowId);
        if (row === null) return noSchedule(workflowId);
        if (!changed) return ok(view(row));
        await recordAudit(repos.audit, source, {
          ...scheduleTarget(workflowId),
          action: 'schedule_resumed',
          summary: { next_fire_at: next?.toISOString() ?? null },
        });
        log.info(
          { workflow_id: workflowId, next_fire_at: next?.toISOString() ?? null },
          'schedule resumed',
        );
        return ok(view(row));
      }),
  };
}

/**
 * The scheduler loop (REQ-233): every replica runs one, with no leader. Each poll fires due
 * schedules until none is left or MAX_FIRES_PER_POLL, then waits `pollMs`. Errors are logged
 * and the loop goes on; the claim's SKIP LOCKED keeps replicas off each other's rows.
 */
export function startScheduler(
  service: Pick<ScheduleService, 'fireNext'>,
  opts: { readonly pollMs: number; readonly log: Logger },
): { stop(): Promise<void> } {
  const state: { stopping: boolean } = { stopping: false };
  const stopped = (): boolean => state.stopping;
  let wake: (() => void) | undefined;
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, ms);
      t.unref();
      wake = () => {
        clearTimeout(t);
        resolve();
      };
    });
  const loop = (async () => {
    while (!stopped()) {
      try {
        for (let i = 0; i < MAX_FIRES_PER_POLL && !stopped(); i += 1) {
          const outcome = await service.fireNext(opts.log);
          if (outcome === 'idle') break;
        }
      } catch (err) {
        opts.log.error({ err }, 'schedule poll failed');
      }
      if (!stopped()) await sleep(opts.pollMs);
    }
  })();
  return {
    async stop() {
      state.stopping = true;
      wake?.();
      await loop;
    },
  };
}
