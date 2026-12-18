import { isJsonObject, type ValidateOptions } from '@relay/engine';
import type { UnitOfWork } from '../datasource/unit-of-work.js';
import type { Repositories } from '../repositories/repositories.js';
import { rebased, showcaseSeeds } from './demo-showcase.js';
import { prepareSeeds, publishSeeds, type SeedResult } from './load-seeds.js';

/**
 * Where a multi-mode stack's mock world answers (REQ-719 part four, D-3245). The pack's http
 * steps name the single-mode forwarder's `localhost:9210`, which the multi-mode guard refuses.
 */
export const DEMO_MOCK_WORLD_URL = 'http://mock-world:9210';
const LOCAL_MOCK_WORLD = 'http://localhost:9210';

type SeedSet = { readonly workflows: readonly unknown[] };

/** The pack's seeds with a fresh webhook secret each: the pack's own are public (REQ-276). */
export function packSeedsWithFreshSecrets(seeds: unknown, secret: () => string): SeedSet {
  const list = isJsonObject(seeds) && Array.isArray(seeds['workflows']) ? seeds['workflows'] : [];
  return {
    workflows: list.map((wf: unknown) => {
      if (!isJsonObject(wf) || !isJsonObject(wf['trigger']) || wf['trigger']['type'] !== 'webhook')
        return wf;
      return { ...wf, trigger: { ...wf['trigger'], secret: secret() } };
    }),
  };
}

export interface DemoSeedInput {
  /** Parsed `pack/data/node_catalog.json` and `seed_workflows.json`. */
  readonly catalog: unknown;
  readonly packSeeds: unknown;
  /** The folder holding `templates/<id>/manifest.json` for the showcases. */
  readonly templatesDir: URL;
  /** A fresh webhook secret for each webhook trigger (`newWebhookSecret` in @relay/clients). */
  readonly secret: () => string;
  readonly githubUrl?: string;
  /** Where the seeds' `localhost:9210` calls go instead; DEMO_MOCK_WORLD_URL by default. */
  readonly mockWorldUrl?: string;
  readonly newId: () => string;
  /** Each seed set as it is stored, such as its ai steps on a gateway route; as read by default. */
  readonly prepare?: (seeds: SeedSet) => SeedSet;
  /** The features publish allows each set, widened by the caller (ai routes). */
  readonly validate?: (options: ValidateOptions) => ValidateOptions;
}

export interface DemoSeedResult {
  readonly pack: SeedResult;
  readonly showcases: SeedResult;
  /** What each set was validated with, so a later version is checked the same way. */
  readonly packValidate: ValidateOptions;
  readonly showcaseValidate: ValidateOptions;
}

/**
 * The trial org's demo workflows, the pack's seeds and the showcases, published in the unit of
 * work's workspace with server-picked ids and the seed id as the slug (REQ-719, D-3243), in one
 * transaction. Each is insert-if-absent, so a second call adds only what is missing.
 */
export async function seedDemoWorkflows(
  uow: UnitOfWork<Repositories>,
  input: DemoSeedInput,
): Promise<DemoSeedResult> {
  const mockWorld = input.mockWorldUrl ?? DEMO_MOCK_WORLD_URL;
  const own = input.prepare ?? ((seeds: SeedSet) => seeds);
  const prepare = (seeds: SeedSet): SeedSet =>
    own({
      workflows: seeds.workflows.map((wf: unknown) =>
        isJsonObject(wf) ? rebased(wf, LOCAL_MOCK_WORLD, mockWorld) : wf,
      ),
    });
  const widen = input.validate ?? ((options: ValidateOptions) => options);
  const packValidate = widen({});
  // The triage showcase's guard block and the incident showcase's GITHUB_TOKEN reference.
  const showcaseValidate = widen({ aiInputGuard: true, secrets: true });
  // Both sets are read and checked first, then published together: a fault leaves neither.
  const packSet = prepareSeeds({
    catalog: input.catalog,
    seeds: prepare(packSeedsWithFreshSecrets(input.packSeeds, input.secret)),
    validate: packValidate,
    newId: input.newId,
  });
  const showcaseSet = prepareSeeds({
    catalog: input.catalog,
    seeds: prepare(showcaseSeeds(input.templatesDir, input.secret, input.githubUrl)),
    validate: showcaseValidate,
    newId: input.newId,
  });
  const { pack, showcases } = await uow.transaction(async (repos) => ({
    ok: true,
    pack: await publishSeeds(repos, packSet),
    showcases: await publishSeeds(repos, showcaseSet),
  }));
  return { pack, showcases, packValidate, showcaseValidate };
}
