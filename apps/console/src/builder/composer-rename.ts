import type { WorkflowDefinition } from '@relay/contract';
import { readRef, templateParts } from './template-parts.js';

/**
 * Reference-safe renames for an AI step's answers (REQ-321): what other steps read from the step
 * follows the new name, so a rename never leaves a `{{...}}` pointing at nothing.
 */

type Rewrite = (text: string) => string;

export function mapStrings(value: unknown, f: Rewrite): unknown {
  if (typeof value === 'string') return f(value);
  if (Array.isArray(value)) return value.map((v) => mapStrings(v, f));
  if (typeof value === 'object' && value !== null) return mapObject(value, f);
  return value;
}

function mapObject(value: object, f: Rewrite): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapStrings(v, f)]));
}

function renamePath(path: string, id: string, from: string, to: string): string | null {
  const ref = readRef(path);
  if (ref.kind !== 'node' || ref.nodeId !== id || ref.field[0] !== from) return null;
  return ['nodes', id, 'output', to, ...ref.field.slice(1)].join('.');
}

// A composer fence names its input; it moves with the reference, so the prompt still reads back.
const FENCE_OPEN = /(<data tag="[a-z0-9]{12}" from=")([^"\n]*)(">)/g;

/**
 * `text` with each data reference, and each composer fence's input, moved to the path `move`
 * gives it; one `move` leaves as null, and all plain text, stays as typed.
 */
export function moveRefs(text: string, move: (path: string) => string | null): string {
  if (!text.includes('{{')) return text;
  return templateParts(text)
    .map((p) => {
      if (p.kind === 'text') {
        return p.text.replace(FENCE_OPEN, (whole, open: string, path: string, close: string) => {
          const moved = move(path);
          return moved === null ? whole : `${open}${moved}${close}`;
        });
      }
      if (p.ref.kind === 'not_data') return p.raw;
      const moved = move(p.ref.path);
      return moved === null ? p.raw : `{{${moved}}}`;
    })
    .join('');
}

/** `text` with each reference to `nodes.<id>.output.<from>…` moved to `<to>`; the rest as typed. */
export function renameInText(text: string, id: string, from: string, to: string): string {
  return moveRefs(text, (path) => renamePath(path, id, from, to));
}

/**
 * Every step's params with references to answer `from` of step `id` renamed to `to`. Only the
 * params `templatable` names for a type are rewritten (a code step's source is program text, not
 * a template); a type it doesn't know, the catalog still loading too, has none rewritten.
 */
export function renameAnswerRefs(
  definition: WorkflowDefinition,
  id: string,
  from: string,
  to: string,
  templatable: (type: string) => readonly string[] | undefined,
): WorkflowDefinition {
  if (from === to) return definition;
  const rewrite = (t: string): string => renameInText(t, id, from, to);
  return {
    ...definition,
    nodes: definition.nodes.map((n) => {
      if (n.params === undefined) return n;
      const only = templatable(n.type);
      if (only === undefined) return n;
      const params = { ...n.params };
      for (const key of only) {
        if (Object.hasOwn(params, key)) params[key] = mapStrings(params[key], rewrite);
      }
      return { ...n, params };
    }),
  };
}

/** Whether `left` is exactly one reference to answer `field` of step `id`, and nothing else. */
function readsAnswer(left: unknown, id: string, field: string): boolean {
  if (typeof left !== 'string') return false;
  const parts = templateParts(left.trim());
  const [only] = parts;
  return (
    parts.length === 1 &&
    only?.kind === 'ref' &&
    only.ref.kind === 'node' &&
    only.ref.nodeId === id &&
    only.ref.field.length === 1 &&
    only.ref.field[0] === field
  );
}

/**
 * Conditions that compare answer `field` of step `id` with the choice `from` now compare with
 * `to`, so renaming a choice keeps every branch on it.
 */
export function renameChoiceCompares(
  definition: WorkflowDefinition,
  id: string,
  field: string,
  from: string,
  to: string,
): WorkflowDefinition {
  if (from === to) return definition;
  return {
    ...definition,
    nodes: definition.nodes.map((n) => {
      if (n.type !== 'condition' || n.params === undefined) return n;
      const { left, right } = n.params;
      // Either side can hold the answer; the literal on the other side is the one renamed.
      if (right === from && readsAnswer(left, id, field)) {
        return { ...n, params: { ...n.params, right: to } };
      }
      if (left === from && readsAnswer(right, id, field)) {
        return { ...n, params: { ...n.params, left: to } };
      }
      return n;
    }),
  };
}
