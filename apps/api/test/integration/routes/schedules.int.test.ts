import { sql } from 'kysely';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ErrorBody, Schedule } from '@relay/contract';
import { createScheduleRepository } from '@relay/db';
import { AUTH, startApi, type ApiHarness } from '../../support/api-harness.js';

const JSON_HEADERS = { ...AUTH, 'content-type': 'application/json' };
const log = pino({ level: 'silent' });

let prod: ApiHarness;
let graded: ApiHarness;
beforeAll(async () => {
  [prod, graded] = await Promise.all([
    startApi({ env: { RELAY_PROFILE: 'production' } }),
    startApi(),
  ]);
});
afterAll(async () => {
  await Promise.all([prod.close(), graded.close()]);
});
beforeEach(async () => {
  // Each test fires only its own schedules.
  await sql`UPDATE schedules SET paused_at = now()`.execute(prod.db);
});

function def(id: string, trigger: Record<string, unknown>): Record<string, unknown> {
  return {
    id,
    name: `Schedule ${id}`,
    trigger: { type: 'schedule', cron: '*/5 * * * *', ...trigger },
    entry: 'say',
    limits: { max_steps: 5, timeout_seconds: 60, max_ai_tokens: 0 },
    nodes: [
      {
        id: 'say',
        type: 'notify',
        params: { channel: 'chat', to: '#x', message: 'tick' },
        next: null,
      },
    ],
  };
}

const send = (h: ApiHarness, method: 'POST' | 'PUT', url: string, payload?: unknown) =>
  h.app.inject({
    method,
    url,
    headers: JSON_HEADERS,
    ...(payload === undefined ? {} : { payload: JSON.stringify(payload) }),
  });
const get = (h: ApiHarness, url: string) => h.app.inject({ method: 'GET', url, headers: AUTH });

async function publish(id: string, trigger: Record<string, unknown> = {}): Promise<void> {
  expect((await send(prod, 'POST', '/workflows', def(id, trigger))).statusCode).toBe(201);
  const res = await send(prod, 'POST', `/workflows/${id}/publish`);
  expect(res.statusCode, res.body).toBe(200);
}

/** Makes the schedule due: its next occurrence `agoSeconds` in the past, and unpaused. */
async function dueAgo(id: string, agoSeconds: number): Promise<Date> {
  const res = await sql<{ next_fire_at: Date }>`
    UPDATE schedules SET paused_at = NULL,
           next_fire_at = date_trunc('minute', now()) - make_interval(secs => ${agoSeconds})
     WHERE workflow_id = ${id} RETURNING next_fire_at`.execute(prod.db);
  const row = res.rows[0];
  if (row === undefined) throw new Error(`no schedule for ${id}`);
  return row.next_fire_at;
}

async function runsOf(id: string) {
  const res = await sql<{
    id: string;
    trigger_type: string;
    scheduled_for: Date | null;
    input: Record<string, unknown>;
    status: string;
  }>`SELECT id, trigger_type, scheduled_for, input, status FROM runs
      WHERE workflow_id = ${id} ORDER BY scheduled_for`.execute(prod.db);
  return res.rows;
}

async function scheduleOf(id: string): Promise<Schedule> {
  const res = await get(prod, `/workflows/${id}/schedule`);
  expect(res.statusCode, res.body).toBe(200);
  return Schedule.parse(JSON.parse(res.body));
}

/** The audit rows (REQ-215) whose target or summary names this workflow, oldest first. */
async function auditOf(id: string) {
  const res = await sql<{ action: string; actor_type: string; channel: string; summary: unknown }>`
    SELECT action, actor_type, channel, summary FROM audit_events
     WHERE target_id = ${id} OR summary->>'workflow_id' = ${id} ORDER BY id`.execute(prod.db);
  return res.rows;
}

async function fireAll(): Promise<string[]> {
  const scheduler = prod.scheduler;
  if (scheduler === undefined) throw new Error('the production harness has no scheduler');
  const outcomes: string[] = [];
  for (;;) {
    const o = await scheduler.fireNext(log);
    if (o === 'idle') return outcomes;
    outcomes.push(o);
  }
}

describe('schedules (REQ-233)', () => {
  it('REQ-233: publishing a schedule trigger stores it with the next occurrence; GET reads it', async () => {
    await publish('wf_s_pub', { timezone: 'europe/berlin' });
    const s = await scheduleOf('wf_s_pub');
    expect(s).toMatchObject({
      workflow_id: 'wf_s_pub',
      cron: '*/5 * * * *',
      timezone: 'Europe/Berlin', // stored under its canonical name
      overlap: 'skip',
      catch_up: 'once',
      paused: false,
      last_fired_at: null,
    });
    expect(s.next_fire_at).not.toBeNull();
    expect(new Date(s.next_fire_at ?? 0).getUTCMinutes() % 5).toBe(0);
  });

  it('REQ-233: a due schedule fires one run with scheduled_for and the schedule moves past now', async () => {
    await publish('wf_s_fire');
    const due = await dueAgo('wf_s_fire', 0);
    expect(await fireAll()).toEqual(['fired']);
    const runs = await runsOf('wf_s_fire');
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      trigger_type: 'schedule',
      scheduled_for: due,
      input: { scheduled_for: due.toISOString() },
      status: 'queued',
    });
    const s = await scheduleOf('wf_s_fire');
    expect(new Date(s.next_fire_at ?? 0).getTime()).toBeGreaterThan(Date.now() - 1_000);
    expect(s.last_fired_at).not.toBeNull();
    // The fire is audited in its own transaction, as the system through the scheduler.
    expect((await auditOf('wf_s_fire')).filter((a) => a.action === 'triggered')).toEqual([
      {
        action: 'triggered',
        actor_type: 'system',
        channel: 'scheduler',
        summary: {
          workflow_id: 'wf_s_fire',
          trigger_type: 'schedule',
          scheduled_for: due.toISOString(),
        },
      },
    ]);
  });

  it('REQ-233: catch-up fires once for many missed occurrences by default', async () => {
    await publish('wf_s_catch', { cron: '* * * * *', overlap: 'allow' });
    await dueAgo('wf_s_catch', 3_600); // sixty missed minutes
    expect(await fireAll()).toEqual(['fired']);
    expect(await runsOf('wf_s_catch')).toHaveLength(1);
  });

  it('REQ-233: catch_up none drops an occurrence more than a minute late, and fires an on-time one', async () => {
    await publish('wf_s_none', { cron: '* * * * *', catch_up: 'none', overlap: 'allow' });
    await dueAgo('wf_s_none', 600);
    expect(await fireAll()).toEqual(['missed']);
    expect(await runsOf('wf_s_none')).toHaveLength(0);
    await dueAgo('wf_s_none', 0);
    expect(await fireAll()).toEqual(['fired']);
  });

  it('REQ-233: overlap skip reads the previous run and skips while it is live; allow fires anyway', async () => {
    await publish('wf_s_skip');
    await dueAgo('wf_s_skip', 600);
    expect(await fireAll()).toEqual(['fired']);
    await dueAgo('wf_s_skip', 0);
    expect(await fireAll()).toEqual(['skipped_overlap']);
    expect(await runsOf('wf_s_skip')).toHaveLength(1);
    // Once the previous run ends, the next occurrence fires.
    await sql`UPDATE runs SET status = 'succeeded', finished_at = now() WHERE workflow_id = 'wf_s_skip'`.execute(
      prod.db,
    );
    await dueAgo('wf_s_skip', 0);
    expect(await fireAll()).toEqual(['fired']);

    await publish('wf_s_allow', { overlap: 'allow' });
    await dueAgo('wf_s_allow', 600);
    expect(await fireAll()).toEqual(['fired']);
    await dueAgo('wf_s_allow', 0);
    expect(await fireAll()).toEqual(['fired']);
    expect(await runsOf('wf_s_allow')).toHaveLength(2);
  });

  it('REQ-233: a second run for one occurrence is impossible; the fire sees it and moves on', async () => {
    await publish('wf_s_dup', { overlap: 'allow' });
    const due = await dueAgo('wf_s_dup', 0);
    expect(await fireAll()).toEqual(['fired']);
    await sql`UPDATE schedules SET next_fire_at = ${due} WHERE workflow_id = 'wf_s_dup'`.execute(
      prod.db,
    );
    expect(await fireAll()).toEqual(['duplicate']);
    expect(await runsOf('wf_s_dup')).toHaveLength(1);
    await expect(
      sql`INSERT INTO runs (id, workflow_id, definition_snapshot, status, trigger_type, input, trace_id, scheduled_for)
          SELECT 'run_dup_direct', id, definition, 'queued', 'schedule', '{}', 'x', ${due}
            FROM workflows WHERE id = 'wf_s_dup'`.execute(prod.db),
    ).rejects.toThrow(/runs_schedule_occurrence_key/);
  });

  it('REQ-233: a duplicate fire of one occurrence writes no queued event for a run that never exists', async () => {
    await publish('wf_s_dup_event', { overlap: 'allow' });
    const due = await dueAgo('wf_s_dup_event', 0);
    expect(await fireAll()).toEqual(['fired']);
    const events = () =>
      sql<{ run_id: string }>`SELECT run_id FROM run_events
        WHERE workflow_id = 'wf_s_dup_event' AND to_status = 'queued'`.execute(prod.db);
    const [fired] = await runsOf('wf_s_dup_event');
    expect((await events()).rows).toEqual([{ run_id: fired?.id }]);
    await sql`UPDATE schedules SET next_fire_at = ${due}
               WHERE workflow_id = 'wf_s_dup_event'`.execute(prod.db);
    expect(await fireAll()).toEqual(['duplicate']);
    expect((await events()).rows).toEqual([{ run_id: fired?.id }]);
  });

  it('REQ-233: a failed fire holds back its occurrence, never one the row has moved on to', async () => {
    await publish('wf_s_hold', { overlap: 'allow' });
    // Sub-millisecond, as a row written by SQL can be: the claim reads it cut to the millisecond.
    const due = (
      await sql<{ next_fire_at: Date }>`
        UPDATE schedules SET paused_at = NULL, next_fire_at = now() - interval '1.2345 seconds'
         WHERE workflow_id = 'wf_s_hold' RETURNING next_fire_at`.execute(prod.db)
    ).rows[0]?.next_fire_at;
    if (due === undefined) throw new Error('no schedule for wf_s_hold');
    const held = async () =>
      (
        await sql<{ retry_after: Date | null }>`
          SELECT retry_after FROM schedules WHERE workflow_id = 'wf_s_hold'`.execute(prod.db)
      ).rows[0]?.retry_after;
    await sql
      .raw(
        `CREATE FUNCTION refuse_schedule_run() RETURNS trigger LANGUAGE plpgsql AS $$
         BEGIN RAISE EXCEPTION 'run refused'; END $$;
         CREATE TRIGGER refuse_schedule_run BEFORE INSERT ON runs
           FOR EACH ROW WHEN (NEW.workflow_id = 'wf_s_hold') EXECUTE FUNCTION refuse_schedule_run();`,
      )
      .execute(prod.db);
    try {
      // The row is still at the failed occurrence: held back, so the next poll finds nothing.
      expect(await fireAll()).toEqual(['error']);
      expect((await held())?.getTime()).toBeGreaterThan(Date.now());
      expect(await runsOf('wf_s_hold')).toHaveLength(0);
    } finally {
      await sql
        .raw('DROP TRIGGER refuse_schedule_run ON runs; DROP FUNCTION refuse_schedule_run()')
        .execute(prod.db);
    }
    // Another replica fired it and moved the row on before the hold-back landed: left alone.
    await sql`UPDATE schedules SET retry_after = NULL, next_fire_at = next_fire_at + interval '5 minutes'
               WHERE workflow_id = 'wf_s_hold'`.execute(prod.db);
    await createScheduleRepository(prod.db).deferRetry('wf_s_hold', 60, due);
    expect(await held()).toBeNull();
  });

  it('REQ-233: replicas fire concurrently with no leader, and each occurrence runs exactly once', async () => {
    const ids = ['wf_s_race_a', 'wf_s_race_b', 'wf_s_race_c', 'wf_s_race_d'];
    for (const id of ids) await publish(id, { overlap: 'allow' });
    // Earlier tests leave every-minute schedules behind; once a minute turns they are due again
    // and would join the race.
    await sql`UPDATE schedules SET next_fire_at = now() + interval '1 day'
               WHERE workflow_id <> ALL(${ids})`.execute(prod.db);
    for (const id of ids) await dueAgo(id, 0);
    const scheduler = prod.scheduler;
    if (scheduler === undefined) throw new Error('no scheduler');
    const replicas = await Promise.all(
      Array.from({ length: 6 }, async () => {
        const mine: string[] = [];
        for (;;) {
          const o = await scheduler.fireNext(log);
          if (o === 'idle') return mine;
          mine.push(o);
        }
      }),
    );
    expect(replicas.flat().sort()).toEqual(['fired', 'fired', 'fired', 'fired']);
    // The drill's check: no occurrence has two runs.
    const dupes = await sql<{ n: number }>`
      SELECT count(*)::int AS n FROM (
        SELECT workflow_id, scheduled_for FROM runs WHERE scheduled_for IS NOT NULL
         GROUP BY 1, 2 HAVING count(*) > 1) d`.execute(prod.db);
    expect(dupes.rows[0]?.n).toBe(0);
  });

  it('REQ-233: pause stops firing; resume fires from the next occurrence after now, not the paused ones', async () => {
    await publish('wf_s_pause');
    await dueAgo('wf_s_pause', 0);
    const paused = await send(prod, 'POST', '/workflows/wf_s_pause/schedule/pause');
    expect(Schedule.parse(JSON.parse(paused.body)).paused).toBe(true);
    expect(await fireAll()).toEqual([]);
    const resumed = Schedule.parse(
      JSON.parse((await send(prod, 'POST', '/workflows/wf_s_pause/schedule/resume')).body),
    );
    expect(resumed.paused).toBe(false);
    expect(new Date(resumed.next_fire_at ?? 0).getTime()).toBeGreaterThan(Date.now() - 1_000);
    expect(await fireAll()).toEqual([]);
    expect(await runsOf('wf_s_pause')).toHaveLength(0);
    // A second resume changes nothing and records nothing.
    await send(prod, 'POST', '/workflows/wf_s_pause/schedule/resume');
    const actions = (await auditOf('wf_s_pause')).map((a) => [a.action, a.channel]);
    expect(actions.filter(([a]) => a?.startsWith('schedule_') === true)).toEqual([
      ['schedule_paused', 'api'],
      ['schedule_resumed', 'api'],
    ]);
  });

  it('REQ-233: a workflow back in draft does not fire; publishing another trigger removes the schedule', async () => {
    await publish('wf_s_draft');
    expect(
      (await send(prod, 'PUT', '/workflows/wf_s_draft', def('wf_s_draft', {}))).statusCode,
    ).toBe(200);
    await dueAgo('wf_s_draft', 600);
    expect(await fireAll()).toEqual([]);
    // Back to published: it starts from now, and nothing from the draft period is caught up.
    expect((await send(prod, 'POST', '/workflows/wf_s_draft/publish')).statusCode).toBe(200);
    const back = await scheduleOf('wf_s_draft');
    expect(new Date(back.next_fire_at ?? 0).getTime()).toBeGreaterThan(Date.now() - 1_000);
    expect(await fireAll()).toEqual([]);
    expect(await runsOf('wf_s_draft')).toHaveLength(0);
    const manual = { ...def('wf_s_draft', {}), trigger: { type: 'manual' } };
    expect((await send(prod, 'PUT', '/workflows/wf_s_draft', manual)).statusCode).toBe(200);
    expect((await send(prod, 'POST', '/workflows/wf_s_draft/publish')).statusCode).toBe(200);
    const res = await get(prod, '/workflows/wf_s_draft/schedule');
    expect(res.statusCode).toBe(404);
    expect(ErrorBody.parse(JSON.parse(res.body)).error.code).toBe('not_found');
  });

  it('REQ-233: a save back to draft while publish waits for the row restarts the schedule from now', async () => {
    await publish('wf_s_draft_race');
    let waiting: ReturnType<typeof send> | undefined;
    // The held update stands in for a PUT of the same definition (live edit off) after publish's
    // read, with an occurrence from the draft period left on the schedule.
    await prod.db.transaction().execute(async (trx) => {
      await sql`UPDATE workflows SET status = 'draft', published_version = NULL,
                       updated_at = updated_at + interval '1 second'
                 WHERE id = 'wf_s_draft_race'`.execute(trx);
      await sql`UPDATE schedules SET next_fire_at = now() - interval '10 minutes'
                 WHERE workflow_id = 'wf_s_draft_race'`.execute(trx);
      waiting = send(prod, 'POST', '/workflows/wf_s_draft_race/publish');
      const held = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(trx);
      const holder = held.rows[0]?.pid ?? 0;
      for (let i = 0; i < 100; i += 1) {
        // Only publish's own row lock, waiting on this transaction, counts.
        const row = await sql<{ n: number }>`SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'
            AND ${holder}::int = ANY (pg_blocking_pids(pid))
            AND query ILIKE '%from "workflows"%for no key update%'`.execute(prod.db);
        if ((row.rows[0]?.n ?? 0) > 0) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      throw new Error('publish never waited on the held row');
    });
    if (waiting === undefined) throw new Error('the publish never started');
    expect((await waiting).statusCode).toBe(200);
    const back = await scheduleOf('wf_s_draft_race');
    expect(new Date(back.next_fire_at ?? 0).getTime()).toBeGreaterThan(Date.now() - 1_000);
  });

  it('REQ-233: at start the scheduler reconciles: a published schedule without a row gets one, a stale row goes and never fires', async () => {
    const scheduler = prod.scheduler;
    if (scheduler === undefined) throw new Error('the production harness has no scheduler');
    // Published before 0023, or while RELAY_SCHEDULES was off: no row.
    await publish('wf_s_old');
    await sql`DELETE FROM schedules WHERE workflow_id = 'wf_s_old'`.execute(prod.db);
    // A row left behind by a publish of a webhook trigger while the flag was off.
    const hook = {
      ...def('wf_s_stale', {}),
      trigger: { type: 'webhook', secret: 'whsec_stale_1' },
    };
    expect((await send(prod, 'POST', '/workflows', hook)).statusCode).toBe(201);
    expect((await send(prod, 'POST', '/workflows/wf_s_stale/publish')).statusCode).toBe(200);
    await sql`INSERT INTO schedules (workspace_id, workflow_id, cron, next_fire_at)
      SELECT workspace_id, id, '* * * * *', now() - interval '5 minutes'
        FROM workflows WHERE id = 'wf_s_stale'`.execute(prod.db);
    expect(await fireAll()).toEqual([]); // the claim checks the serving trigger
    expect(await scheduler.reconcile(log)).toMatchObject({ added: 1 });
    expect((await scheduleOf('wf_s_old')).paused).toBe(false);
    expect((await get(prod, '/workflows/wf_s_stale/schedule')).statusCode).toBe(404);
    expect(await runsOf('wf_s_stale')).toHaveLength(0);
    // A second pass changes nothing.
    expect(await scheduler.reconcile(log)).toEqual({ added: 0, removed: 0 });
  });

  /** Runs `held` in a transaction on its own connection, commits it once `during` is under way. */
  async function whileHeld(held: string, during: () => Promise<unknown>): Promise<void> {
    await prod.db.connection().execute(async (conn) => {
      await sql`BEGIN`.execute(conn);
      await sql.raw(held).execute(conn);
      const running = during();
      // Long enough for `during` to read and reach the held row lock.
      await new Promise((r) => setTimeout(r, 300));
      await sql`COMMIT`.execute(conn);
      await running;
    });
  }

  it('REQ-233: a resume that races a publish of a new cron resumes on the published cron', async () => {
    await publish('wf_s_race_resume', { cron: '0 0 * * *' });
    expect(
      (await send(prod, 'POST', '/workflows/wf_s_race_resume/schedule/pause')).statusCode,
    ).toBe(200);
    // A publish changing the cron to every minute, mid-flight: the pause survives it.
    await whileHeld(
      `UPDATE schedules SET cron = '* * * * *', next_fire_at = date_trunc('minute', now()) + interval '1 minute'
        WHERE workflow_id = 'wf_s_race_resume'`,
      () => send(prod, 'POST', '/workflows/wf_s_race_resume/schedule/resume'),
    );
    const after = await scheduleOf('wf_s_race_resume');
    expect(after.paused).toBe(false);
    expect(new Date(after.next_fire_at ?? 0).getTime()).toBeLessThan(Date.now() + 120_000);
  });

  it('REQ-233: a startup reconcile that races a publish keeps the published cron', async () => {
    const scheduler = prod.scheduler;
    if (scheduler === undefined) throw new Error('the production harness has no scheduler');
    await publish('wf_s_race_rec', { cron: '0 0 * * *' });
    // The publish of a minute cron, mid-flight: the workflow row locked, a new version serving,
    // and the schedule row written, none of it committed yet.
    await whileHeld(
      `SELECT 1 FROM workflows WHERE id = 'wf_s_race_rec' FOR NO KEY UPDATE;
       INSERT INTO workflow_versions (workspace_id, workflow_id, version, definition)
         SELECT workspace_id, workflow_id, version + 1,
                jsonb_set(definition, '{trigger,cron}', '"* * * * *"')
           FROM workflow_versions WHERE workflow_id = 'wf_s_race_rec'
          ORDER BY version DESC LIMIT 1;
       UPDATE workflows SET published_version = published_version + 1 WHERE id = 'wf_s_race_rec';
       UPDATE schedules SET cron = '* * * * *' WHERE workflow_id = 'wf_s_race_rec';`,
      () => scheduler.reconcile(log),
    );
    expect((await scheduleOf('wf_s_race_rec')).cron).toBe('* * * * *');
  });

  it('REQ-233: publish refuses a bad cron, zone or policy with the error at its path', async () => {
    const cases: [Record<string, unknown>, string, string][] = [
      [{ cron: '61 * * * *' }, 'invalid_cron', 'trigger.cron'],
      [{ timezone: 'Mars/Base' }, 'invalid_cron', 'trigger.timezone'],
      [{ overlap: 'queue' }, 'invalid_enum_value', 'trigger.overlap'],
      [{ catch_up: 'all' }, 'invalid_enum_value', 'trigger.catch_up'],
    ];
    for (const [i, [trigger, code, path]] of cases.entries()) {
      const id = `wf_s_bad_${String(i)}`;
      expect((await send(prod, 'POST', '/workflows', def(id, trigger))).statusCode).toBe(201);
      const res = await send(prod, 'POST', `/workflows/${id}/publish`);
      expect(res.statusCode, res.body).toBe(422);
      const body = ErrorBody.parse(JSON.parse(res.body));
      expect(body.error.details?.find((d) => d.path === path)?.code).toBe(code);
    }
  });

  it('REQ-233: publish refuses a cron that never fires, first or on update, paused or not', async () => {
    const never = '0 0 30 2 *';
    const state = async (id: string) =>
      (
        await sql<{ status: string; published_version: number | null; versions: string }>`
          SELECT w.status, w.published_version,
                 (SELECT count(*) FROM workflow_versions v WHERE v.workflow_id = w.id) AS versions
            FROM workflows w WHERE w.id = ${id}`.execute(prod.db)
      ).rows[0];
    const refused = async (id: string): Promise<void> => {
      const before = await state(id);
      const res = await send(prod, 'POST', `/workflows/${id}/publish`);
      expect(res.statusCode, res.body).toBe(422);
      const body = ErrorBody.parse(JSON.parse(res.body));
      expect(body.error.code).toBe('invalid_cron');
      expect(body.error.details?.find((d) => d.path === 'trigger.cron')?.code).toBe('invalid_cron');
      // The publish rolled back: no new version, and the workflow's status is what it was.
      expect(await state(id)).toEqual(before);
    };
    const bad = await send(prod, 'POST', '/workflows', def('wf_s_never', { cron: never }));
    expect(bad.statusCode).toBe(201);
    await refused('wf_s_never');
    expect((await get(prod, '/workflows/wf_s_never/schedule')).statusCode).toBe(404);
    // Update of a published schedule, unpaused then paused: the saved row stays as it was.
    await publish('wf_s_never_up');
    for (const paused of [false, true]) {
      if (paused) {
        const p = await send(prod, 'POST', '/workflows/wf_s_never_up/schedule/pause');
        expect(p.statusCode).toBe(200);
      }
      const edit = await send(
        prod,
        'PUT',
        '/workflows/wf_s_never_up',
        def('wf_s_never_up', { cron: never }),
      );
      expect(edit.statusCode, edit.body).toBe(200);
      await refused('wf_s_never_up');
      const read = await get(prod, '/workflows/wf_s_never_up/schedule');
      const row = Schedule.parse(JSON.parse(read.body));
      expect(row.cron).toBe('*/5 * * * *');
      expect(row.paused).toBe(paused);
    }
    // A normal cron still saves.
    const ok = await send(
      prod,
      'PUT',
      '/workflows/wf_s_never_up',
      def('wf_s_never_up', { cron: '0 0 29 2 *' }),
    );
    expect(ok.statusCode).toBe(200);
    expect((await send(prod, 'POST', '/workflows/wf_s_never_up/publish')).statusCode).toBe(200);
  });

  it('REQ-233: under graded nothing changes: no schedule routes, no scheduler, and the new keys are refused', async () => {
    expect(graded.scheduler).toBeUndefined();
    expect((await get(graded, '/workflows/wf_x/schedule')).statusCode).toBe(404);
    expect(
      (await send(graded, 'POST', '/workflows', def('wf_g_sched', { timezone: 'UTC' }))).statusCode,
    ).toBe(201);
    const res = await send(graded, 'POST', '/workflows/wf_g_sched/publish');
    expect(res.statusCode).toBe(422);
    expect(ErrorBody.parse(JSON.parse(res.body)).error.code).toBe('unknown_trigger_config');
    // A v1 schedule trigger still publishes and never gets a row.
    expect((await send(graded, 'POST', '/workflows', def('wf_g_v1', {}))).statusCode).toBe(201);
    expect((await send(graded, 'POST', '/workflows/wf_g_v1/publish')).statusCode).toBe(200);
    const rows = await sql<{ n: number }>`SELECT count(*)::int AS n FROM schedules`.execute(
      graded.db,
    );
    expect(rows.rows[0]?.n).toBe(0);
  });
});
