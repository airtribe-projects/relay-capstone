import type { TriggerTarget, WorkflowRepository } from '@relay/db';
import type { InputChecker } from '../lib/input-check.js';
import { fail, type Result } from './result.js';

/**
 * REQ-622, D-3424: the version a re-run serves judges its input, as for a manual trigger, even
 * the original input. A run's snapshot leaves `usage` out, so the original version's
 * input_schema comes from its stored definition.
 */
export async function rerunInputRefusal(
  inputCheck: InputChecker | undefined,
  { workflows }: { readonly workflows: Partial<Pick<WorkflowRepository, 'getVersion'>> },
  target: TriggerTarget & { readonly version: number },
  options: { readonly version: 'original' | 'current' },
  input: Readonly<Record<string, unknown>>,
): Promise<Result<never> | undefined> {
  if (inputCheck === undefined) return undefined;
  const { id: workflowId, version } = target;
  let schema = target.definition.usage?.input_schema;
  if (options.version === 'original') {
    if (workflows.getVersion === undefined) throw new Error('version loads are not wired');
    schema = (await workflows.getVersion(workflowId, version))?.definition.usage?.input_schema;
  }
  if (schema === undefined) return undefined;
  const problems = inputCheck.check(workflowId, version, schema, input);
  const [first] = problems;
  if (first === undefined) return undefined;
  return fail(
    'input_invalid',
    `${first.path} ${first.message} (input_schema of version ${String(version)})`,
    problems,
  );
}
