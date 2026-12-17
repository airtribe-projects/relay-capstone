import { newWebhookSecret } from '@relay/clients';
import {
  createRepositories,
  createUnitOfWork,
  newWorkflowId,
  seedDemoWorkflows,
  type UnitOfWorkOptions,
} from '@relay/db';
import type { Wiring } from '../wiring.js';

export interface PersonalOrgSeedWiring {
  /**
   * The pack files and templates folder a new personal org's demo workflows come from; main.ts
   * passes them only with RELAY_SEED_DEMO=showcase (REQ-719 part four, D-3243).
   */
  readonly demoWorkflows?: {
    readonly catalog: unknown;
    readonly packSeeds: unknown;
    readonly templatesDir: URL;
  };
}

/**
 * The trial org's demo workflows for a new personal org's workspace, or undefined when off. A
 * fault is logged and left: the account is already made, and the org works without them.
 */
export function personalOrgSeeder(
  w: Pick<Wiring, 'db' | 'logger' | 'demoWorkflows'>,
  hooks: UnitOfWorkOptions,
): ((workspaceId: string) => Promise<void>) | undefined {
  const files = w.demoWorkflows;
  if (files === undefined) return undefined;
  return async (workspaceId) => {
    try {
      await seedDemoWorkflows(
        createUnitOfWork(w.db, (ex) => createRepositories(ex, { workspaceId }), {
          ...hooks,
          workspaceId,
        }),
        { ...files, secret: newWebhookSecret, newId: () => newWorkflowId() },
      );
    } catch (err) {
      w.logger.error({ err, workspace_id: workspaceId }, 'demo workflows not seeded');
    }
  };
}
