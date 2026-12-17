import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createDb, createOrgPlanRepository, createPool, SHOWCASE_SEED_IDS } from '@relay/db';
import { catalogPlan, trialOrgLimits } from '@relay/engine';
import {
  provisionTrialOrg,
  TRIAL_ORG_ID,
  TRIAL_WORKSPACE_ID,
} from '../../../src/setup/trial-org.js';
import { createTestDatabase, type TestDatabase } from '../../../../../test/harness/test-db.js';

const PACK_DATA = new URL('../../../../../pack/data/', import.meta.url);
const TEMPLATES = new URL('../../../../../templates/', import.meta.url);
const pack = z
  .object({
    workflows: z.array(
      z.object({ id: z.string(), trigger: z.object({ secret: z.string().optional() }) }),
    ),
  })
  .parse(JSON.parse(readFileSync(new URL('seed_workflows.json', PACK_DATA), 'utf8'))).workflows;
const PACK_IDS = pack.map((w) => w.id);
const PACK_SECRETS = pack.flatMap((w) =>
  w.trigger.secret === undefined ? [] : [w.trigger.secret],
);
const SEED_IDS = [...PACK_IDS, ...SHOWCASE_SEED_IDS].sort();

let db: TestDatabase;
const run = () =>
  provisionTrialOrg({
    databaseUrl: db.url,
    packDataDir: PACK_DATA,
    templatesDir: TEMPLATES,
    log: () => undefined,
  });

type Row = {
  id: string;
  slug: string;
  status: string;
  definition: { trigger: { secret?: string } };
};
const trialWorkflows = async () =>
  (
    await db.pool.query<Row>(
      'SELECT id, slug, status, definition FROM workflows WHERE workspace_id = $1 ORDER BY slug',
      [TRIAL_WORKSPACE_ID],
    )
  ).rows;
const defaultWorkflowCount = async () =>
  Number(
    (
      await db.pool.query<{ n: string }>(
        `SELECT count(*) AS n FROM workflows WHERE workspace_id = 'ws_default'`,
      )
    ).rows[0]?.n,
  );

beforeAll(async () => {
  db = await createTestDatabase();
});
afterAll(async () => {
  await db.drop();
});

describe('the hosted trial demo org (REQ-719)', () => {
  let before: number;

  it('REQ-719: makes the org, its workspace, the trial plan and the demo workflows in that workspace', async () => {
    before = await defaultWorkflowCount();
    const first = await run();
    expect(first).toMatchObject({ org: 'created', workspace: 'created', plan: 'created' });
    expect([...first.inserted].sort()).toEqual(SEED_IDS);
    expect(first.existing).toEqual([]);
    const ws = await db.pool.query(`SELECT org_id FROM workspaces WHERE id = $1`, [
      TRIAL_WORKSPACE_ID,
    ]);
    expect(ws.rows).toEqual([{ org_id: TRIAL_ORG_ID }]);
    const rows = await trialWorkflows();
    expect(rows.map((r) => r.slug)).toEqual(SEED_IDS);
    for (const r of rows) {
      expect(r.status).toBe('published');
      // Server-picked ids, as every multi-mode workflow gets (REQ-705).
      expect(r.id).toMatch(/^wf_[0-9A-HJKMNP-TV-Z]{26}$/);
      // The pack's webhook secrets are public; the org's hooks get fresh ones.
      if (r.definition.trigger.secret !== undefined)
        expect(PACK_SECRETS).not.toContain(r.definition.trigger.secret);
    }
  });

  it('REQ-719: the org runs on the free plan with the trial override, read as the api reads it', async () => {
    const plan = await db.pool.query<{
      plan_key: string;
      limits: unknown;
      limits_override: unknown;
    }>('SELECT plan_key, limits, limits_override FROM org_plans WHERE org_id = $1', [TRIAL_ORG_ID]);
    expect(plan.rows[0]?.plan_key).toBe('free');
    expect(plan.rows[0]?.limits).toEqual(catalogPlan('free').limits);
    const pool = createPool(
      {
        connectionString: db.url,
        max: 1,
        applicationName: 'trial-org-test',
        statementTimeoutMs: 5_000,
        idleInTransactionTimeoutMs: 5_000,
      },
      { onIdleClientError: () => undefined },
    );
    try {
      const read = await createOrgPlanRepository(createDb(pool), {
        workspaceId: TRIAL_WORKSPACE_ID,
      }).current();
      expect(read).toEqual({ planKey: 'free', limits: trialOrgLimits() });
      // The REQ-486 limits that map: the trial's pool of 50 live runs, the shared login and an
      // owner, one day of runs, and tighter monthly counts than free.
      expect(read?.limits).toMatchObject({
        queued_jobs: 50,
        members: 2,
        workspaces: 1,
        retention_days: 1,
        ai_spend_micros_per_month: 0,
      });
      expect(read?.limits.runs_per_month).toBeLessThan(
        catalogPlan('free').limits.runs_per_month ?? 0,
      );
      expect(read?.limits.workflows).toBeGreaterThanOrEqual(SEED_IDS.length);
    } finally {
      await pool.end();
    }
  });

  it('REQ-719: a second run changes nothing, keeps an operator override and restores a deleted seed', async () => {
    const ids = (await trialWorkflows()).map((r) => r.id);
    await db.pool.query(
      `UPDATE org_plans SET limits_override = '{"runs_per_month": 42}' WHERE org_id = $1`,
      [TRIAL_ORG_ID],
    );
    const again = await run();
    expect(again).toMatchObject({ org: 'existing', workspace: 'existing', plan: 'existing' });
    expect(again.inserted).toEqual([]);
    expect([...again.existing].sort()).toEqual(SEED_IDS);
    expect((await trialWorkflows()).map((r) => r.id)).toEqual(ids);
    const override = await db.pool.query<{ limits_override: unknown }>(
      'SELECT limits_override FROM org_plans WHERE org_id = $1',
      [TRIAL_ORG_ID],
    );
    expect(override.rows[0]?.limits_override).toEqual({ runs_per_month: 42 });

    const gone = SHOWCASE_SEED_IDS[0];
    // One transaction: the published-version reference is checked at commit.
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ id: string }>(
        'SELECT id FROM workflows WHERE workspace_id = $1 AND slug = $2',
        [TRIAL_WORKSPACE_ID, gone],
      );
      await client.query('DELETE FROM workflow_versions WHERE workflow_id = $1', [rows[0]?.id]);
      await client.query('DELETE FROM workflows WHERE id = $1', [rows[0]?.id]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    expect((await run()).inserted).toEqual([gone]);
    expect((await trialWorkflows()).map((r) => r.slug)).toEqual(SEED_IDS);
  });

  it("REQ-725: the trial org doesn't ask its shared members for two-step; the default org still does (D-3235)", async () => {
    const { rows } = await db.pool.query<{ id: string; require_member_totp: boolean }>(
      `SELECT id, require_member_totp FROM organizations WHERE id IN ($1, 'org_default') ORDER BY id`,
      [TRIAL_ORG_ID],
    );
    expect(rows).toEqual([
      { id: 'org_default', require_member_totp: true },
      { id: TRIAL_ORG_ID, require_member_totp: false },
    ]);
  });

  it('REQ-725: a second run keeps the two-step setting the org has (D-3235)', async () => {
    await db.pool.query(`UPDATE organizations SET require_member_totp = true WHERE id = $1`, [
      TRIAL_ORG_ID,
    ]);
    await run();
    const { rows } = await db.pool.query<{ require_member_totp: boolean }>(
      `SELECT require_member_totp FROM organizations WHERE id = $1`,
      [TRIAL_ORG_ID],
    );
    expect(rows[0]?.require_member_totp).toBe(true);
    await db.pool.query(`UPDATE organizations SET require_member_totp = false WHERE id = $1`, [
      TRIAL_ORG_ID,
    ]);
  });

  it('REQ-719: the default org is untouched, so single mode is unaffected', async () => {
    expect(await defaultWorkflowCount()).toBe(before);
    const plan = await db.pool.query(
      `SELECT plan_key, limits_override FROM org_plans WHERE org_id = 'org_default'`,
    );
    expect(plan.rows).toEqual([{ plan_key: 'unlimited', limits_override: null }]);
  });

  it('REQ-719: refuses a workspace id another org already holds', async () => {
    await expect(
      provisionTrialOrg({
        databaseUrl: db.url,
        orgId: 'org_other_trial',
        workspaceId: 'ws_default',
        packDataDir: PACK_DATA,
        templatesDir: TEMPLATES,
        log: () => undefined,
      }),
    ).rejects.toThrow(/belongs to org_default/);
    const org = await db.pool.query(`SELECT id FROM organizations WHERE id = 'org_other_trial'`);
    expect(org.rows).toEqual([]);
  });

  type Versioned = {
    slug: string;
    published_version: number;
    definition: { nodes: { id: string; type: string }[]; ai_routes?: Record<string, string> };
  };
  const serving = async (workspaceId: string) =>
    (
      await db.pool.query<Versioned>(
        `SELECT w.slug, w.published_version, v.definition
           FROM workflows w
           JOIN workflow_versions v
             ON v.workflow_id = w.id AND v.version = w.published_version
          WHERE w.workspace_id = $1
          ORDER BY w.slug`,
        [workspaceId],
      )
    ).rows;
  const aiNodes = (row: Versioned) =>
    row.definition.nodes.filter((n) => n.type === 'ai').map((n) => n.id);
  // A grader's publish straight into the tables: `next` is a jsonb expression over the current
  // definition, written as the next version and as the workflow's definition (no draft left).
  const publishRaw = async (workspaceId: string, slug: string, next: string, arg: string) => {
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ id: string }>(
        `UPDATE workflows SET definition = ${next}, published_version = published_version + 1
          WHERE workspace_id = $1 AND slug = $2 RETURNING id`,
        [workspaceId, slug, arg],
      );
      await client.query(
        `INSERT INTO workflow_versions (workspace_id, workflow_id, version, definition)
         SELECT workspace_id, id, published_version, definition FROM workflows WHERE id = $1`,
        [rows[0]?.id],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  };

  it('REQ-719: --ai-route moves the seeded ai steps onto that route as one new version, once', async () => {
    const draftSlug = 'wf_support_triage';
    // A grader's unpublished edit: that workflow keeps its draft and its serving version.
    await db.pool.query(
      `UPDATE workflows SET definition = jsonb_set(definition, '{name}', '"edited"')
        WHERE workspace_id = $1 AND slug = $2`,
      [TRIAL_WORKSPACE_ID, draftSlug],
    );
    // Another org with the same seed slugs, unrouted: routing ws_trial never reaches it.
    await provisionTrialOrg({
      databaseUrl: db.url,
      orgId: 'org_bystander',
      workspaceId: 'ws_bystander',
      packDataDir: PACK_DATA,
      templatesDir: TEMPLATES,
      log: () => undefined,
    });
    // The bystander's same-slug workflow already names routes, so an unscoped lookup that lands on
    // it skips the trial's own copy and fails below. Which row an unscoped tie returns isn't fixed,
    // so the scoping itself is pinned by workflow-slugs.int.test.ts (same slug, other workspace).
    const sample = (await serving(TRIAL_WORKSPACE_ID)).find(
      (r) => r.slug !== draftSlug && aiNodes(r).length > 0,
    );
    if (sample === undefined) throw new Error('no seed with an ai step');
    const named = JSON.stringify(Object.fromEntries(aiNodes(sample).map((id) => [id, 'other'])));
    await publishRaw(
      'ws_bystander',
      sample.slug,
      `jsonb_set(definition, '{ai_routes}', $3::jsonb)`,
      named,
    );
    const bystander = await serving('ws_bystander');
    const before = await serving(TRIAL_WORKSPACE_ID);
    const routed = await provisionTrialOrg({
      databaseUrl: db.url,
      packDataDir: PACK_DATA,
      templatesDir: TEMPLATES,
      aiRoute: 'demo',
      log: () => undefined,
    });
    expect(routed.inserted).toEqual([]);
    const expected = before
      .filter((r) => r.slug !== draftSlug && aiNodes(r).length > 0)
      .map((r) => r.slug)
      .sort();
    expect(expected.length).toBeGreaterThan(0);
    expect([...routed.routed].sort()).toEqual(expected);
    for (const row of await serving(TRIAL_WORKSPACE_ID)) {
      const was = before.find((r) => r.slug === row.slug);
      if (expected.includes(row.slug)) {
        expect(row.published_version).toBe((was?.published_version ?? 0) + 1);
        expect(row.definition.ai_routes).toEqual(
          Object.fromEntries(aiNodes(row).map((id) => [id, 'demo'])),
        );
      } else {
        expect(row).toEqual(was);
      }
    }
    const again = await provisionTrialOrg({
      databaseUrl: db.url,
      packDataDir: PACK_DATA,
      templatesDir: TEMPLATES,
      aiRoute: 'demo',
      log: () => undefined,
    });
    expect(again.routed).toEqual([]);
    expect(await serving('ws_bystander')).toEqual(bystander);
  });

  it('REQ-719: a workflow a grader took off the route stays off it when --ai-route runs again', async () => {
    const slug = 'wf_refund_once';
    // The grader's publish: the same definition without ai_routes, as its next version.
    const client = await db.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query<{ id: string; definition: Record<string, unknown> }>(
        'SELECT id, definition FROM workflows WHERE workspace_id = $1 AND slug = $2',
        [TRIAL_WORKSPACE_ID, slug],
      );
      const row = rows[0];
      if (row === undefined) throw new Error(`no ${slug}`);
      const { ai_routes: _gone, ...unrouted } = row.definition;
      expect(_gone).toBeDefined();
      await client.query(
        `INSERT INTO workflow_versions (workspace_id, workflow_id, version, definition)
         SELECT workspace_id, id, published_version + 1, $2 FROM workflows WHERE id = $1`,
        [row.id, unrouted],
      );
      await client.query(
        `UPDATE workflows SET definition = $2, published_version = published_version + 1
          WHERE id = $1`,
        [row.id, unrouted],
      );
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
    const before = (await serving(TRIAL_WORKSPACE_ID)).find((r) => r.slug === slug);
    expect(before?.definition.ai_routes).toBeUndefined();
    const again = await provisionTrialOrg({
      databaseUrl: db.url,
      packDataDir: PACK_DATA,
      templatesDir: TEMPLATES,
      aiRoute: 'demo',
      log: () => undefined,
    });
    expect(again.routed).toEqual([]);
    expect((await serving(TRIAL_WORKSPACE_ID)).find((r) => r.slug === slug)).toEqual(before);
  });

  it('REQ-719: a seed that fails validation with the route is logged as left unrouted, and the others are routed', async () => {
    const options = {
      databaseUrl: db.url,
      orgId: 'org_skip_trial',
      workspaceId: 'ws_skip_trial',
      packDataDir: PACK_DATA,
      templatesDir: TEMPLATES,
    };
    await provisionTrialOrg({ ...options, log: () => undefined });
    const before = await serving('ws_skip_trial');
    const bad = before.find((r) => aiNodes(r).length > 0);
    if (bad === undefined) throw new Error('no seed with an ai step');
    // A grader's publish the validator refuses: a step of a type the catalog doesn't have.
    const stray = JSON.stringify([{ id: 'stray_step', type: 'no_such_type' }]);
    await publishRaw(
      'ws_skip_trial',
      bad.slug,
      `jsonb_set(definition, '{nodes}', (definition -> 'nodes') || $3::jsonb)`,
      stray,
    );
    const stored = (await serving('ws_skip_trial')).find((r) => r.slug === bad.slug);
    const lines: string[] = [];
    const routed = await provisionTrialOrg({
      ...options,
      aiRoute: 'demo',
      log: (line) => lines.push(line),
    });
    expect(lines.filter((l) => l.includes('left unrouted'))).toEqual([
      expect.stringMatching(new RegExp(`^${bad.slug} left unrouted: .+ with routes$`)),
    ]);
    const others = before.filter((r) => r.slug !== bad.slug && aiNodes(r).length > 0);
    expect(others.length).toBeGreaterThan(0);
    expect([...routed.routed].sort()).toEqual(others.map((r) => r.slug).sort());
    expect((await serving('ws_skip_trial')).find((r) => r.slug === bad.slug)).toEqual(stored);
  });

  it('REQ-719: a new demo org with --ai-route seeds its ai steps on the route from version 1', async () => {
    const result = await provisionTrialOrg({
      databaseUrl: db.url,
      orgId: 'org_routed_trial',
      workspaceId: 'ws_routed_trial',
      packDataDir: PACK_DATA,
      templatesDir: TEMPLATES,
      aiRoute: 'demo',
      log: () => undefined,
    });
    expect([...result.inserted].sort()).toEqual(SEED_IDS);
    expect(result.routed).toEqual([]);
    const rows = await serving('ws_routed_trial');
    expect(rows.some((r) => aiNodes(r).length > 0)).toBe(true);
    for (const row of rows) {
      expect(row.published_version).toBe(1);
      const ids = aiNodes(row);
      expect(row.definition.ai_routes).toEqual(
        ids.length === 0 ? undefined : Object.fromEntries(ids.map((id) => [id, 'demo'])),
      );
    }
  });

  it('REQ-719: a workflow moved to draft while --ai-route waits on its row lock is left as a draft', async () => {
    const make = (aiRoute?: string) =>
      provisionTrialOrg({
        databaseUrl: db.url,
        orgId: 'org_race_trial',
        workspaceId: 'ws_race_trial',
        packDataDir: PACK_DATA,
        templatesDir: TEMPLATES,
        ...(aiRoute === undefined ? {} : { aiRoute }),
        log: () => undefined,
      });
    await make();
    const target = (await serving('ws_race_trial')).find((r) => aiNodes(r).length > 0);
    if (target === undefined) throw new Error('no seed with an ai step');
    const holder = await db.pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(
        `SELECT id FROM workflows WHERE workspace_id = 'ws_race_trial' AND slug = $1 FOR UPDATE`,
        [target.slug],
      );
      const routing = make('demo');
      // Until routing has read the row as published and waits for the lock.
      for (let waited = 0; ; waited += 50) {
        const { rows } = await db.pool.query<{ n: string }>(
          `SELECT count(*) AS n FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`,
        );
        if (Number(rows[0]?.n) > 0) break;
        if (waited > 20_000) throw new Error('routing never waited on the row lock');
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      // An identical save that unpublishes: the definition still matches what routing read.
      await holder.query(
        `UPDATE workflows SET status = 'draft', published_at = NULL, published_version = NULL
          WHERE workspace_id = 'ws_race_trial' AND slug = $1`,
        [target.slug],
      );
      await holder.query('COMMIT');
      const result = await routing;
      expect(result.routed).not.toContain(target.slug);
    } finally {
      holder.release();
    }
    const after = await db.pool.query<{ status: string; published_version: number | null }>(
      `SELECT status, published_version FROM workflows
        WHERE workspace_id = 'ws_race_trial' AND slug = $1`,
      [target.slug],
    );
    expect(after.rows[0]).toEqual({ status: 'draft', published_version: null });
  });

  it('REQ-719: refuses a route name the gateway would refuse', async () => {
    await expect(
      provisionTrialOrg({
        databaseUrl: db.url,
        packDataDir: PACK_DATA,
        templatesDir: TEMPLATES,
        aiRoute: 'Demo/Route',
        log: () => undefined,
      }),
    ).rejects.toThrow(/isn't a gateway route name/);
  });
});
