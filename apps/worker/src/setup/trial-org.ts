import { newWebhookSecret } from '@relay/clients';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import {
  createDb,
  createPool,
  createRepositories,
  createUnitOfWork,
  newWorkflowId,
  provisionOrg,
  seedDemoWorkflows,
  type ProvisionOrgResult,
  type Repositories,
  type UnitOfWork,
} from '@relay/db';
import {
  catalogPlan,
  isJsonObject,
  loadCatalog,
  TRIAL_LIMITS_OVERRIDE,
  TRIAL_PLAN_KEY,
  validateDefinition,
  type Catalog,
  type ValidateOptions,
  type WorkflowDefinition,
} from '@relay/engine';

/** The demo org's ids on a multi-mode stack (REQ-719); fixed so every run finds the same one. */
export const TRIAL_ORG_ID = 'org_trial';
export const TRIAL_WORKSPACE_ID = 'ws_trial';

export interface TrialOrgOptions {
  /** The owner's login: the api and worker roles can't make orgs or plans. */
  readonly databaseUrl: string;
  readonly orgId?: string;
  readonly workspaceId?: string;
  readonly name?: string;
  /** The folder holding node_catalog.json and seed_workflows.json. */
  readonly packDataDir: URL;
  /** The folder holding `templates/<id>/manifest.json` for the showcases. */
  readonly templatesDir: URL;
  readonly demoGithubUrl?: string;
  /**
   * The gateway route every seeded ai step names (`ai_routes`), so the demo runs on the
   * workspace's own provider key; unset, the steps stay unrouted.
   */
  readonly aiRoute?: string;
  readonly log: (message: string) => void;
}

export interface TrialOrgResult extends ProvisionOrgResult {
  /** Seed ids (each the workflow's slug) added now and those already in the workspace. */
  readonly inserted: readonly string[];
  readonly existing: readonly string[];
  /** Seed ids already present that got `ai_routes` now, as a new published version. */
  readonly routed: readonly string[];
}

/** A route name as the gateway accepts it (REQ-415). */
export const AI_ROUTE_NAME = /^[a-z][a-z0-9-]{0,39}$/;

/** What a definition's ai nodes would name, or null when it has none to route. */
function routesFor(nodes: unknown, route: string): Record<string, string> | null {
  if (!Array.isArray(nodes)) return null;
  const ids = nodes.flatMap((n: unknown) =>
    isJsonObject(n) && n['type'] === 'ai' && typeof n['id'] === 'string' ? [n['id']] : [],
  );
  return ids.length === 0 ? null : Object.fromEntries(ids.map((id) => [id, route]));
}

/** Each seed's ai steps on `route`; a seed that already names routes keeps its own. */
export function seedsOnRoute(
  seeds: { readonly workflows: readonly unknown[] },
  route: string,
): { readonly workflows: readonly unknown[] } {
  return {
    workflows: seeds.workflows.map((wf: unknown) => {
      if (!isJsonObject(wf) || wf['ai_routes'] !== undefined) return wf;
      const routes = routesFor(wf['nodes'], route);
      return routes === null ? wf : { ...wf, ai_routes: routes };
    }),
  };
}

/**
 * Makes the hosted trial's demo org on a multi-mode stack (REQ-719, D-2195), or finds it: the
 * org, one workspace, the free plan with the trial override, and the demo workflows published in
 * that workspace. Every part is insert-if-absent, so a second run changes nothing, and an
 * operator's later change to the override or a grader's edit to a workflow survives it.
 */
export async function provisionTrialOrg(options: TrialOrgOptions): Promise<TrialOrgResult> {
  const orgId = options.orgId ?? TRIAL_ORG_ID;
  const workspaceId = options.workspaceId ?? TRIAL_WORKSPACE_ID;
  const name = options.name ?? 'Relay demo';
  const pool = createPool(
    {
      connectionString: options.databaseUrl,
      max: 1,
      applicationName: 'relay-trial-org',
      statementTimeoutMs: 5_000,
      idleInTransactionTimeoutMs: 15_000,
    },
    {
      onIdleClientError: (err) => {
        options.log(`idle client failed: ${err.message}`);
      },
    },
  );
  try {
    const db = createDb(pool);
    const made = await provisionOrg(db, {
      orgId,
      workspaceId,
      name,
      planKey: TRIAL_PLAN_KEY,
      limits: catalogPlan(TRIAL_PLAN_KEY).limits,
      limitsOverride: TRIAL_LIMITS_OVERRIDE,
      // Graders share one login here, so the org doesn't ask them for two-step (D-3235). Set
      // only when the org is made; an existing org keeps what its owner chose.
      requireMemberTotp: false,
    });
    // Seeds as the workspace's own, with server-picked ids and the seed id as the slug (REQ-705).
    const scope = { workspaceId };
    const uow = createUnitOfWork(db, (ex) => createRepositories(ex, scope), { workspaceId });
    const read = (dir: URL, file: string): unknown =>
      JSON.parse(readFileSync(new URL(file, dir), 'utf8'));
    const catalog = read(options.packDataDir, 'node_catalog.json');
    const route = options.aiRoute;
    if (route !== undefined && !AI_ROUTE_NAME.test(route))
      throw new Error(`ai route "${route}" isn't a gateway route name`);
    const seeded = await seedDemoWorkflows(uow, {
      catalog,
      packSeeds: read(options.packDataDir, 'seed_workflows.json'),
      templatesDir: options.templatesDir,
      secret: newWebhookSecret,
      ...(options.demoGithubUrl === undefined ? {} : { githubUrl: options.demoGithubUrl }),
      newId: () => newWorkflowId(),
      ...(route === undefined
        ? {}
        : {
            prepare: (seeds) => seedsOnRoute(seeds, route),
            validate: (opts) => ({ ...opts, aiRoutes: true }),
          }),
    });
    const { pack, showcases } = seeded;
    const existing = [...pack.existing, ...showcases.existing];
    // Each seed is checked as it was at insert: the showcases with their own features.
    const moved =
      route === undefined
        ? []
        : await routeExisting(uow, {
            seeds: [
              ...pack.existing.map((slug) => ({ slug, validate: seeded.packValidate })),
              ...showcases.existing.map((slug) => ({ slug, validate: seeded.showcaseValidate })),
            ],
            route,
            catalog: loadCatalog(catalog),
            log: options.log,
          });
    for (const slug of moved) options.log(`${slug} now names route ${route ?? ''}`);
    return {
      ...made,
      inserted: [...pack.inserted, ...showcases.inserted],
      existing,
      routed: moved,
    };
  } finally {
    await pool.end();
  }
}

/**
 * Seeds from before the route was set keep their unrouted version, since seeding never
 * overwrites (D-026). This publishes one more version naming the route, only for a workflow
 * that is published, has no unpublished draft and has never named a route in any version, so a
 * grader's edit stays, unrouting a step included. One that fails publish validation with the
 * route is logged and left as it is, so tenant content never blocks the deploy.
 */
async function routeExisting(
  uow: UnitOfWork<Repositories>,
  input: {
    readonly seeds: readonly { readonly slug: string; readonly validate: ValidateOptions }[];
    readonly route: string;
    readonly catalog: Catalog;
    readonly log: (message: string) => void;
  },
): Promise<readonly string[]> {
  const { moved } = await uow.transaction(async (repos) => {
    const moved: string[] = [];
    for (const { slug, validate } of input.seeds) {
      const serving = await repos.workflows.getTriggerTarget(slug, 'slug');
      if (serving === null || serving.status !== 'published' || serving.version === null) continue;
      const record = await repos.workflows.getForUpdate(serving.id);
      if (record === null || record.definition.ai_routes !== undefined) continue;
      if (!isDeepStrictEqual(record.definition, serving.definition)) continue;
      const routes = routesFor(record.definition.nodes, input.route);
      if (routes === null) continue;
      if (await everRouted(repos, serving.id, serving.version)) continue;
      const next: WorkflowDefinition = { ...record.definition, ai_routes: routes };
      const checked = validateDefinition(next, input.catalog, validate);
      if (!checked.ok) {
        input.log(
          `${slug} left unrouted: ${checked.errors.map((e) => e.code).join(', ')} with routes`,
        );
        continue;
      }
      await repos.workflows.update(serving.id, next, { keepPublished: true });
      const published = await repos.workflows.publish(serving.id, next);
      if (published.kind !== 'published')
        throw new Error(`${slug} didn't publish: ${published.kind}`);
      moved.push(slug);
    }
    return { ok: true, moved };
  });
  return moved;
}

/** Whether any version up to `latest` named routes: then routing is the grader's call now. */
async function everRouted(repos: Repositories, id: string, latest: number): Promise<boolean> {
  for (let v = latest; v >= 1; v -= 1) {
    const version = await repos.workflows.getVersion(id, v);
    if (version?.definition.ai_routes !== undefined) return true;
  }
  return false;
}
