import type { Kysely } from 'kysely';
import {
  createAiBudgetRepository,
  createPromptRepository,
  createWorkflowRepository,
  type Database,
} from '@relay/db';
import { currentScope } from '../tenancy/request-tenant.js';

/** Repositories the risk read needs; budgets and prompt text only when their flags are on (REQ-601). */
export function workflowRiskRepos(on: { readonly budgets: boolean; readonly prompts: boolean }) {
  return (ex: Kysely<Database>) => ({
    workflows: createWorkflowRepository(ex, currentScope()),
    ...(on.budgets ? { budgets: createAiBudgetRepository(ex, currentScope()) } : {}),
    ...(on.prompts ? { prompts: createPromptRepository(ex, currentScope()) } : {}),
  });
}
