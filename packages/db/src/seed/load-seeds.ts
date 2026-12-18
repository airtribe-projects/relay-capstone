import {
  loadCatalog,
  loadSeedWorkflows,
  parseDefinition,
  validateDefinition,
  type ValidateOptions,
  type WorkflowDefinition,
} from '@relay/engine';
import type { UnitOfWork } from '../datasource/unit-of-work.js';
import type { Repositories } from '../repositories/repositories.js';

export interface SeedInput {
  /** Parsed `pack/data/node_catalog.json`; the caller reads the file. */
  readonly catalog: unknown;
  /** Parsed `pack/data/seed_workflows.json`. */
  readonly seeds: unknown;
  /** The features publish allows for these seeds; none by default, as for the pack's (REQ-509). */
  readonly validate?: ValidateOptions;
  /**
   * Multi mode (REQ-719): each seed gets a fresh id from this and keeps its own id as the slug,
   * so a seed present in the workspace is found by slug and another tenant's ids never collide.
   */
  readonly newId?: () => string;
}

export interface SeedResult {
  readonly inserted: readonly string[];
  /** Ids already present; never overwritten, so an edit made through the API survives. */
  readonly existing: readonly string[];
}

export class SeedError extends Error {
  override readonly name = 'SeedError';
  constructor(
    readonly workflowId: string,
    readonly codes: readonly string[],
  ) {
    super(`seed ${workflowId} fails publish validation: ${codes.join(', ')}`);
  }
}

/** A seed set checked and given its stored ids, ready to publish in a caller's transaction. */
export interface PreparedSeeds {
  readonly entries: readonly { readonly definition: WorkflowDefinition; readonly seedId: string }[];
  readonly freshIds: boolean;
}

/**
 * Gives each seed its stored id, then runs publish validation on what will be stored, so a bad
 * fresh id is refused here rather than written. Throws SeedError naming the seed's own id.
 */
export function prepareSeeds(input: SeedInput): PreparedSeeds {
  const catalog = loadCatalog(input.catalog);
  const entries = loadSeedWorkflows(input.seeds).map((seed) => {
    // The seed file was parsed, but a fresh id was not: parse what will be stored.
    const parsed =
      input.newId === undefined ? null : parseDefinition({ ...seed, id: input.newId() });
    if (parsed?.ok === false)
      throw new SeedError(
        seed.id,
        parsed.issues.map((i) => `invalid:${i.path}`),
      );
    const definition = parsed?.definition ?? seed;
    const result = validateDefinition(definition, catalog, input.validate);
    if (!result.ok)
      throw new SeedError(
        seed.id,
        result.errors.map((e) => e.code),
      );
    return { definition, seedId: seed.id };
  });
  return { entries, freshIds: input.newId !== undefined };
}

/** Inserts each prepared seed that is absent; the seed's own id is the slug for a fresh id. */
export async function publishSeeds(
  repos: Repositories,
  prepared: PreparedSeeds,
): Promise<SeedResult> {
  const inserted: string[] = [];
  const existing: string[] = [];
  for (const { definition, seedId } of prepared.entries) {
    const added = prepared.freshIds
      ? await repos.workflows.insertPublishedIfAbsent(definition, seedId)
      : await repos.workflows.insertPublishedIfAbsent(definition);
    if (added) inserted.push(seedId);
    else existing.push(seedId);
  }
  return { inserted, existing };
}

/**
 * Publishes the pack's seeds with their original ids, inserting only ids that don't exist yet,
 * all in one transaction (D-026). Every seed must pass publish validation first.
 */
export async function loadSeeds(
  uow: UnitOfWork<Repositories>,
  input: SeedInput,
): Promise<SeedResult> {
  const prepared = prepareSeeds(input);
  const { inserted, existing } = await uow.transaction(async (repos) => ({
    ok: true,
    ...(await publishSeeds(repos, prepared)),
  }));
  return { inserted, existing };
}
