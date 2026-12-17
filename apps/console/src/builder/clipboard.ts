import type { WorkflowDefinition } from '@relay/contract';
import { mapStrings, moveRefs } from './composer-rename.js';
import { readRef } from './template-parts.js';
import {
  checkEdge,
  done,
  fail,
  freeId,
  isCondition,
  pointEdge,
  repeatedIds,
  targetOf,
  type EdgeRef,
  type EditResult,
  type NodeDef,
} from './edits.js';

export const CLIP_KIND = 'relay.steps';
export const CLIP_MAX_NODES = 200;
export const CLIP_MAX_BYTES = 1024 * 1024;
/** As deep as `usage` may nest (the contract's USAGE_JSON_MAX_DEPTH); deeper overflows JSON.stringify. */
export const CLIP_MAX_DEPTH = 64;

// The contract's CREDENTIAL_HEADER and REDACTED; the console imports contract types only, and a
// unit test keeps these equal.
export const CREDENTIAL_HEADER =
  /^(authorization|proxy-authorization|cookie|x-relay-secret|x-api-key|api-key)$/i;
export const REDACTED = '[Redacted]';

const NODE_KEYS = new Set(['id', 'type', 'params', 'next', 'on_true', 'on_false']);
const LINKS = ['next', 'on_true', 'on_false'] as const;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const HEADER_GROUPS: ReadonlySet<string> = new Set(['headers', 'header']);

// The api's read rule: `headers` and `header` groups at any depth, an agent tool's
// `request.headers` included; past the depth cap the subtree goes whole.
function credentialsIn(input: unknown, value: string, depth: number): unknown {
  if (depth > CLIP_MAX_DEPTH) return value;
  if (Array.isArray(input)) return input.map((v) => credentialsIn(v, value, depth + 1));
  if (!isRecord(input)) return input;
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(input)) {
    if (!HEADER_GROUPS.has(key) || !isRecord(v)) {
      out[key] = credentialsIn(v, value, depth + 1);
      continue;
    }
    const safe: Record<string, unknown> = {};
    for (const [name, h] of Object.entries(v)) {
      safe[name] = CREDENTIAL_HEADER.test(name) ? value : credentialsIn(h, value, depth + 2);
    }
    out[key] = safe;
  }
  return out;
}

// Every credential header's value replaced: with REDACTED on copy, with '' on paste.
function credentialsAs(node: NodeDef, value: string): NodeDef {
  if (node.params === undefined) return node;
  const params = credentialsIn(node.params, value, 0);
  return isRecord(params) ? { ...node, params } : node;
}

export function depthWithin(value: unknown, max: number): boolean {
  const stack: { readonly v: unknown; readonly depth: number }[] = [{ v: value, depth: 0 }];
  for (let top = stack.pop(); top !== undefined; top = stack.pop()) {
    if (top.v === null || typeof top.v !== 'object') continue;
    if (top.depth + 1 > max) return false;
    for (const item of Array.isArray(top.v) ? top.v : Object.values(top.v)) {
      stack.push({ v: item, depth: top.depth + 1 });
    }
  }
  return true;
}

/** Selected ids in run order: the order a walk from the entry meets them, then the rest. */
function runOrder(definition: WorkflowDefinition, ids: ReadonlySet<string>): NodeDef[] {
  const byId = new Map(definition.nodes.map((n) => [n.id, n]));
  const order: string[] = [];
  const seen = new Set<string>();
  const queue = definition.entry === '' ? [] : [definition.entry];
  for (let i = 0; i < queue.length; i += 1) {
    const id = queue[i];
    const node = id === undefined ? undefined : byId.get(id);
    if (id === undefined || node === undefined || seen.has(id)) continue;
    seen.add(id);
    order.push(id);
    for (const port of isCondition(node)
      ? (['on_true', 'on_false'] as const)
      : (['next'] as const)) {
      const t = node[port];
      if (t != null) queue.push(t);
    }
  }
  for (const n of definition.nodes) if (!seen.has(n.id)) order.push(n.id);
  return order.flatMap((id) => {
    const node = byId.get(id);
    return node !== undefined && ids.has(id) ? [node] : [];
  });
}

/**
 * The selection as `text/plain` JSON: run order, links out of the selection set to End,
 * credential headers redacted. Null when nothing selected is a step.
 */
export function copySteps(definition: WorkflowDefinition, ids: readonly string[]): string | null {
  // A repeated id can't say which of its steps it means, so neither is copied.
  const repeated = repeatedIds(definition);
  const picked = new Set(ids.filter((id) => !repeated.has(id)));
  const nodes = runOrder(definition, picked).map((node) => {
    const out: NodeDef = credentialsAs({ ...node }, REDACTED);
    for (const port of LINKS) {
      const t = node[port];
      if (t != null && !picked.has(t)) out[port] = null;
    }
    return out;
  });
  if (nodes.length === 0) return null;
  return JSON.stringify({ kind: CLIP_KIND, version: 1, nodes }, null, 2);
}

export type ParsedClip =
  | { readonly ok: true; readonly nodes: readonly NodeDef[] }
  | { readonly ok: false; readonly message: string };

const bad = (message: string): ParsedClip => ({ ok: false, message });

function parseNode(raw: unknown, i: number): NodeDef | string {
  const where = `Step ${String(i + 1)}`;
  if (!isRecord(raw)) return `${where} isn't an object.`;
  const extra = Object.keys(raw).find((k) => !NODE_KEYS.has(k));
  if (extra !== undefined) return `${where} has an unknown key, ${extra}.`;
  const { id, type, params } = raw;
  if (typeof id !== 'string' || id === '') return `${where} has no id.`;
  if (typeof type !== 'string' || type === '') return `${where} has no type.`;
  if (params !== undefined && !isRecord(params)) return `${where}'s params aren't an object.`;
  if (!depthWithin(params, CLIP_MAX_DEPTH)) {
    return `${where}'s params nest more than ${String(CLIP_MAX_DEPTH)} levels deep.`;
  }
  const node: NodeDef = { id, type, ...(params === undefined ? {} : { params }) };
  for (const port of LINKS) {
    const t = raw[port];
    if (t === undefined) continue;
    if (t !== null && typeof t !== 'string') return `${where}'s ${port} isn't a step id.`;
    node[port] = t;
  }
  return node;
}

/**
 * Reads pasted text strictly: anything but a clip this builder wrote, whole and self-contained,
 * pastes nothing. Hand-written because the console doesn't load zod; a unit test holds it to
 * the contract's NodeDefinition.
 */
export function parseClip(text: string): ParsedClip {
  // A UTF-16 length past the cap is past it in UTF-8 too; skip encoding a huge paste.
  if (text.length > CLIP_MAX_BYTES || new TextEncoder().encode(text).length > CLIP_MAX_BYTES) {
    return bad('The clipboard holds more than 1 MiB.');
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return bad("The clipboard doesn't hold copied steps.");
  }
  if (!isRecord(raw) || raw['kind'] !== CLIP_KIND) {
    return bad("The clipboard doesn't hold copied steps.");
  }
  const extra = Object.keys(raw).find((k) => k !== 'kind' && k !== 'version' && k !== 'nodes');
  if (extra !== undefined) return bad(`The copied steps have an unknown key, ${extra}.`);
  if (raw['version'] !== 1) return bad('The copied steps come from a newer builder.');
  const list = raw['nodes'];
  if (!Array.isArray(list) || list.length === 0) return bad('The clipboard holds no steps.');
  if (list.length > CLIP_MAX_NODES) {
    return bad(`At most ${String(CLIP_MAX_NODES)} steps paste at once.`);
  }
  const nodes: NodeDef[] = [];
  for (const [i, item] of list.entries()) {
    const node = parseNode(item, i);
    if (typeof node === 'string') return bad(node);
    nodes.push(node);
  }
  const ids = new Set<string>();
  for (const n of nodes) {
    if (ids.has(n.id)) return bad(`Two copied steps are both ${n.id}.`);
    ids.add(n.id);
  }
  for (const n of nodes) {
    for (const port of LINKS) {
      const t = n[port];
      if (t != null && !ids.has(t)) return bad(`${n.id} links to ${t}, which wasn't copied.`);
    }
  }
  // Only the first step takes the edge, so a step no link reaches from it would paste orphaned.
  const head = nodes[0];
  const loose = head === undefined ? undefined : unreached(nodes, head.id);
  if (head !== undefined && loose !== undefined) {
    return bad(`${loose} isn't reached from ${head.id}. Copy the steps between them too.`);
  }
  return { ok: true, nodes };
}

function unreached(nodes: readonly NodeDef[], from: string): string | undefined {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const seen = new Set<string>();
  const queue = [from];
  for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
    const n = byId.get(id);
    if (n === undefined || seen.has(id)) continue;
    seen.add(id);
    for (const port of LINKS) {
      const t = n[port];
      if (t != null) queue.push(t);
    }
  }
  return nodes.find((n) => !seen.has(n.id))?.id;
}

/**
 * Why copied text would not paste back, at copy time, so a selection paste refuses never
 * reaches the clipboard; null when it would paste.
 */
export function copyRefusal(text: string): string | null {
  if (new TextEncoder().encode(text).length > CLIP_MAX_BYTES) {
    return 'These steps are more than 1 MiB, more than paste takes. Copy fewer at a time.';
  }
  const parsed = parseClip(text);
  return parsed.ok ? null : `These steps wouldn't paste. ${parsed.message}`;
}

// References to a pasted step's output move to its copy; one to a step not pasted stays as it is.
function remapRefs(
  node: NodeDef,
  renamed: ReadonlyMap<string, string>,
  templatable: (type: string) => readonly string[] | undefined,
): NodeDef {
  if (node.params === undefined) return node;
  const move = (path: string): string | null => {
    const ref = readRef(path);
    const to = ref.kind === 'node' ? renamed.get(ref.nodeId) : undefined;
    return ref.kind !== 'node' || to === undefined
      ? null
      : ['nodes', to, 'output', ...ref.field].join('.');
  };
  const rewrite = (t: string): string => moveRefs(t, move);
  const params: Record<string, unknown> = { ...node.params };
  // A type the catalog doesn't name (or not yet) has no field known to be a template.
  for (const key of templatable(node.type) ?? []) {
    if (Object.hasOwn(params, key)) params[key] = mapStrings(params[key], rewrite);
  }
  return { ...node, params };
}

/**
 * Pastes parsed steps on an edge under fresh ids. The first takes the edge; every open `next`,
 * and every condition's open Yes, goes on where the edge went, as insert does. Credential headers
 * paste empty: REQ-314 restores a `[Redacted]` by node id, and a fresh id can still be one a
 * stored or drafted step had, so a placeholder could bring back that step's token. A reference
 * to another pasted step's output reads its copy, in the params `templatable` names for the
 * step's type (none for a type it doesn't know).
 */
export function pasteSteps(
  definition: WorkflowDefinition,
  clip: readonly NodeDef[],
  edge: EdgeRef,
  templatable: (type: string) => readonly string[] | undefined = () => undefined,
): EditResult & { readonly ids?: readonly string[] } {
  const first = clip[0];
  if (first === undefined) return fail('bad_clipboard', 'The clipboard holds no steps.');
  const wrong = checkEdge(definition, edge);
  if (wrong !== null) return wrong;
  const onward = targetOf(definition, edge) ?? null;
  const taken = new Set<string>();
  const renamed = new Map<string, string>();
  for (const n of clip) {
    const id = freeId(definition, n.id, taken, '_copy');
    taken.add(id);
    renamed.set(n.id, id);
  }
  const pasted = clip.map((n) => {
    const out: NodeDef = remapRefs(
      credentialsAs({ ...n, id: renamed.get(n.id) ?? n.id }, ''),
      renamed,
      templatable,
    );
    for (const port of LINKS) {
      const t = n[port];
      if (t != null) out[port] = renamed.get(t) ?? null;
    }
    const open = isCondition(n) ? 'on_true' : 'next';
    if (out[open] == null) out[open] = onward;
    return out;
  });
  const head = renamed.get(first.id) ?? first.id;
  const added = { ...definition, nodes: [...definition.nodes, ...pasted] };
  return { ...done(pointEdge(added, edge, head)), ids: pasted.map((n) => n.id) };
}
