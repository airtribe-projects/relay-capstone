import type { WorkflowDefinition } from '@relay/contract';
import { plainText, type NarrateWords } from '@relay/contract/narrate';
import { humaniseKey } from './fields.js';

/** A step as the Simple view names it (D-3011): the author's name, else its id in words. */
export function plainStepName(id: string, name?: string): string {
  const given = name?.trim();
  return given === undefined || given === '' ? plainText(humaniseKey(id)) : plainText(given);
}

/** Every step's Simple view name, for places that read a name map (cards, edges, the form). */
export function simpleNames(
  definition: WorkflowDefinition,
  names: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    definition.nodes.map((n) => [
      n.id,
      plainStepName(n.id, Object.hasOwn(names, n.id) ? names[n.id] : undefined),
    ]),
  );
}

/** The narrator's words for the Simple view: step names as above, data fields humanised. */
export function simpleWords(names: Readonly<Record<string, string>>): NarrateWords {
  return {
    step: (id) => plainStepName(id, Object.hasOwn(names, id) ? names[id] : undefined),
    field: (key) => humaniseKey(key),
  };
}
