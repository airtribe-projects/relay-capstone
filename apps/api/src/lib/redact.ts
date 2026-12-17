import { CREDENTIAL_HEADER, REDACTED, type RedactedDefinition } from '@relay/contract';
import { isJsonObject, templateReferences, type WorkflowDefinition } from '@relay/engine';
import { canonicalJson } from './canonical-json.js';

type NodeDef = WorkflowDefinition['nodes'][number];

/** A `headers` object with every credential value replaced, and other values searched in turn. */
function redactHeaders(headers: Record<string, unknown>, depth: number): unknown {
  const out: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(headers)) {
    out[name] = CREDENTIAL_HEADER.test(name) ? REDACTED : redactHeadersIn(value, depth + 1);
  }
  return out;
}

// http_request's `headers`, and a call_operation's spec `header` params (REQ-494).
const HEADER_GROUPS: readonly string[] = ['headers', 'header'];
const isHeaderGroup = (key: string): boolean => HEADER_GROUPS.includes(key);

/** What a node sends to: its method and URL, or a call_operation's pinned operation (REQ-494). */
const DESTINATION_KEYS: readonly string[] = [
  'method',
  'url',
  'integration',
  'version',
  'operation',
];

/** Past this depth a params subtree is hidden whole on reads and can't carry `[Redacted]` on writes. */
const MAX_DEPTH = 64;

/**
 * Params or a resolved input with credential headers redacted (REQ-045), at any depth: an
 * http_request's `headers`, a call_operation's `header` params (REQ-494) and an agent tool's
 * `request.headers` (REQ-286) all go through the same name rule, whatever the node type.
 */
export function redactHeadersIn(input: unknown, depth = 0): unknown {
  // Fail closed: a header group this deep would otherwise go out unredacted.
  if (depth > MAX_DEPTH) return REDACTED;
  if (Array.isArray(input)) return input.map((v) => redactHeadersIn(v, depth + 1));
  if (!isJsonObject(input)) return input;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    out[key] =
      isHeaderGroup(key) && isJsonObject(value)
        ? redactHeaders(value, depth + 1)
        : redactHeadersIn(value, depth + 1);
  }
  return out;
}

/**
 * The definition as every response shows it: `trigger.secret` and credential headers in node
 * params replaced (REQ-045). Copies into the contract's mutable shape, so the stored record
 * stays frozen.
 */
export function redactDefinition(def: WorkflowDefinition): RedactedDefinition {
  const { secret, ...trigger } = def.trigger;
  return {
    ...def,
    trigger: secret === undefined ? { ...trigger } : { ...trigger, secret: REDACTED },
    limits: { ...def.limits },
    nodes: def.nodes.map((n) => {
      if (n.params === undefined) return { ...n };
      const params = redactHeadersIn(n.params);
      return { ...n, params: isJsonObject(params) ? params : { ...n.params } };
    }),
  };
}

/** Strings held under a destination key at any depth: a node's URL and its agent tools' URLs. */
function destinationTexts(value: unknown): string[] {
  const out: string[] = [];
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    if (Array.isArray(next)) for (const item of next) pending.push(item);
    else if (isJsonObject(next)) {
      for (const [key, item] of Object.entries(next)) {
        if (DESTINATION_KEYS.includes(key) && typeof item === 'string') out.push(item);
        else pending.push(item);
      }
    }
  }
  return out;
}

/** Every string in a value, so an upstream node's whole params count toward what it returns. */
function allTexts(value: unknown): string[] {
  const out: string[] = [];
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const next = pending.pop();
    if (typeof next === 'string') out.push(next);
    else if (Array.isArray(next)) for (const item of next) pending.push(item);
    else if (isJsonObject(next)) for (const item of Object.values(next)) pending.push(item);
  }
  return out;
}

function nodeIdsIn(texts: readonly string[]): string[] {
  return texts.flatMap((t) =>
    templateReferences(t).flatMap((r) => (r.kind === 'node' ? [r.nodeId] : [])),
  );
}

function byId(nodes: unknown): Map<string, Readonly<Record<string, unknown>>> {
  const out = new Map<string, Readonly<Record<string, unknown>>>();
  if (!Array.isArray(nodes)) return out;
  for (const n of nodes) if (isJsonObject(n) && typeof n['id'] === 'string') out.set(n['id'], n);
  return out;
}

// The incoming node as sent against the stored one as shown: an untouched credential comes back
// as `[Redacted]` and matches, while a new value or reference counts as an edit.
const sameAsShown = (
  current: Readonly<Record<string, unknown>> | undefined,
  stored: Readonly<Record<string, unknown>> | undefined,
): boolean =>
  current === undefined || stored === undefined
    ? current === stored
    : canonicalJson(current) === canonicalJson(redactHeadersIn(stored));

/**
 * True when every node a destination template reads, and every node those read in turn, is the
 * same as before. A templated URL resolves from upstream outputs, so an edit there can send a kept
 * credential somewhere new while the node holding it is unchanged.
 */
function upstreamUnchanged(params: unknown, nodes: unknown, before: unknown): boolean {
  const now = byId(nodes);
  const then = byId(before);
  const seen = new Set<string>();
  const pending = nodeIdsIn(destinationTexts(params));
  while (pending.length > 0) {
    const id = pending.pop();
    if (id === undefined || seen.has(id)) continue;
    seen.add(id);
    const current = now.get(id);
    if (!sameAsShown(current, then.get(id))) return false;
    if (current !== undefined)
      for (const up of nodeIdsIn(allTexts(current['params']))) pending.push(up);
  }
  return true;
}

export type RestoreOutcome =
  | { readonly ok: true; readonly definition: WorkflowDefinition }
  | { readonly ok: false; readonly path: string; readonly reason: string };

/** The stored value of a header, matched by name case-insensitively, as HTTP does. */
function storedHeader(headers: unknown, name: string): unknown {
  if (!isJsonObject(headers)) return undefined;
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) if (k.toLowerCase() === lower) return v;
  return undefined;
}

/**
 * A credential is only kept for the destination it was given for: the same node id, type,
 * method and URL as stored, and the same nodes behind any template in that URL. Anything else
 * would let an edit send a stored token somewhere new.
 */
function sameDestination(node: NodeDef, before: NodeDef | undefined): boolean {
  if (before === undefined || before.type !== node.type) return false;
  return DESTINATION_KEYS.every((key) => node.params?.[key] === before.params?.[key]);
}

/**
 * A `PUT` of a definition read back from a GET carries `[Redacted]` where secrets were. Such a
 * value means "keep the stored one" (D-132):
 * - `trigger.secret`, kept from the stored trigger;
 * - a credential header, kept only when its node has the same id, type, method and URL as the
 *   stored node, and the nodes a templated URL reads are unchanged, so a stored token can never
 *   follow an edited URL.
 * The placeholder with nothing that qualifies behind it is refused, so the literal `[Redacted]`
 * can never become a secret.
 */
export function restoreRedacted(
  incoming: WorkflowDefinition,
  stored: WorkflowDefinition | null,
): RestoreOutcome {
  let trigger = incoming.trigger;
  if (trigger.secret === REDACTED) {
    const kept = stored?.trigger.secret;
    if (kept === undefined) {
      return { ok: false, path: 'body.trigger.secret', reason: 'nothing stored to keep' };
    }
    trigger = { ...trigger, secret: kept };
  }
  const nodes: NodeDef[] = [];
  for (const [i, node] of incoming.nodes.entries()) {
    if (node.params === undefined) {
      nodes.push(node);
      continue;
    }
    const before = stored?.nodes.find((n) => n.id === node.id);
    const outcome = restoreIn(node.params, before?.params, {
      sameNode: before !== undefined && before.type === node.type,
      topDestination:
        sameDestination(node, before) &&
        upstreamUnchanged(node.params, incoming.nodes, stored?.nodes),
      path: `body.nodes.${String(i)}.params`,
      lenient: false,
      depth: 0,
    });
    if (!outcome.ok) return outcome;
    nodes.push(isJsonObject(outcome.value) ? { ...node, params: outcome.value } : node);
  }
  return { ok: true, definition: { ...incoming, trigger, nodes } };
}

type Restored =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly path: string; readonly reason: string };

interface RestoreWalk {
  /** The stored node has the same id and type. */
  readonly sameNode: boolean;
  /** The node-level destination (method, URL or pinned operation) is unchanged. */
  readonly topDestination: boolean;
  readonly path: string;
  /** A draft save: leave a placeholder that can't be restored for commit to refuse. */
  readonly lenient: boolean;
  readonly depth: number;
}

/**
 * `[Redacted]` header values put back from the stored params at the same place, at any depth.
 * A nested group (an agent tool's `request.headers`) keeps its stored value only when the
 * object holding it has the same method and URL as the stored one, in the same node.
 */
function restoreIn(incoming: unknown, stored: unknown, walk: RestoreWalk): Restored {
  if (walk.depth > MAX_DEPTH) {
    if (walk.lenient || !JSON.stringify(incoming).includes(JSON.stringify(REDACTED))) {
      return { ok: true, value: incoming };
    }
    return { ok: false, path: walk.path, reason: 'nested too deep to keep a stored value' };
  }
  if (Array.isArray(incoming)) {
    const out: unknown[] = [];
    for (const [i, v] of incoming.entries()) {
      const r = restoreIn(v, Array.isArray(stored) ? stored[i] : undefined, {
        ...walk,
        path: `${walk.path}.${String(i)}`,
        depth: walk.depth + 1,
      });
      if (!r.ok) return r;
      out.push(r.value);
    }
    return { ok: true, value: out };
  }
  if (!isJsonObject(incoming)) return { ok: true, value: incoming };
  const before = isJsonObject(stored) ? stored : undefined;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(incoming)) {
    const path = `${walk.path}.${key}`;
    if (isHeaderGroup(key) && isJsonObject(value)) {
      // Nested, the node's own destination must hold too, so a body-level group can't follow
      // an edited node URL.
      const destination =
        walk.topDestination &&
        (walk.depth === 0 ||
          (walk.sameNode &&
            before !== undefined &&
            before['method'] === incoming['method'] &&
            before['url'] === incoming['url']));
      const r = restoreHeaders(value, before?.[key], destination, { ...walk, path });
      if (!r.ok) return r;
      out[key] = r.value;
      continue;
    }
    const r = restoreIn(value, before?.[key], { ...walk, path, depth: walk.depth + 1 });
    if (!r.ok) return r;
    out[key] = r.value;
  }
  return { ok: true, value: out };
}

function restoreHeaders(
  headers: Record<string, unknown>,
  stored: unknown,
  destination: boolean,
  walk: RestoreWalk,
): Restored {
  const { lenient } = walk;
  const restored: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(headers)) {
    const path = `${walk.path}.${name}`;
    if (value !== REDACTED) {
      // A non-credential value can hold a header group of its own, which reads redact too.
      const r = restoreIn(value, storedHeader(stored, name), {
        ...walk,
        path,
        depth: walk.depth + 2,
      });
      if (!r.ok) return r;
      restored[name] = r.value;
      continue;
    }
    const kept = storedHeader(stored, name);
    let reason: string | null = null;
    if (!CREDENTIAL_HEADER.test(name)) reason = 'not a credential header';
    else if (!destination) reason = 'the node, its method or its URL changed; send the value';
    else if (kept === undefined || kept === REDACTED) reason = 'nothing stored to keep';
    if (reason === null) {
      restored[name] = kept;
    } else if (lenient) {
      restored[name] = value;
    } else {
      return { ok: false, path, reason };
    }
  }
  return { ok: true, value: restored };
}

const keyOf = (value: unknown, key: string): unknown =>
  isJsonObject(value) ? value[key] : undefined;

const nodesOf = (def: Record<string, unknown>): unknown[] =>
  Array.isArray(def['nodes']) ? def['nodes'] : [];

/**
 * A builder draft as responses show it (REQ-314): the same fields as `redactDefinition`, read
 * loosely because a draft may be half built.
 */
export function redactDraftDefinition(def: Record<string, unknown>): Record<string, unknown> {
  // Every value, whatever its shape: a half-built draft's params can be an array or nodes a map.
  // Params sit three levels down (nodes, node, params); counting from there matches what
  // `keepDraftSecrets` walks, so nothing shown is hidden and saved back over the real value.
  const redacted = redactHeadersIn(def, -3);
  const out = isJsonObject(redacted) ? { ...redacted } : {};
  const trigger = out['trigger'];
  return isJsonObject(trigger) && trigger['secret'] !== undefined
    ? { ...out, trigger: { ...trigger, secret: REDACTED } }
    : out;
}

/**
 * A draft save that sends `[Redacted]` back keeps the value the previous draft held there, so a
 * secret typed into the builder survives a reload before commit. A credential header is kept
 * under the same rule as `restoreRedacted`: same node id, type, method and URL as the previous
 * draft's node, and a credential header name, matched case-insensitively. Anything still
 * `[Redacted]` is left for commit, which restores it from the stored workflow or refuses.
 */
export function keepDraftSecrets(
  next: Record<string, unknown>,
  prev: unknown,
): Record<string, unknown> {
  if (!isJsonObject(prev)) return next;
  let out = next;
  const trigger = next['trigger'];
  const prevTrigger = prev['trigger'];
  if (
    isJsonObject(trigger) &&
    trigger['secret'] === REDACTED &&
    isJsonObject(prevTrigger) &&
    typeof prevTrigger['secret'] === 'string' &&
    prevTrigger['secret'] !== REDACTED
  ) {
    out = { ...out, trigger: { ...trigger, secret: prevTrigger['secret'] } };
  }
  const prevNodes = new Map<string, Record<string, unknown>>();
  for (const n of nodesOf(prev)) {
    if (isJsonObject(n) && typeof n['id'] === 'string') prevNodes.set(n['id'], n);
  }
  if (prevNodes.size === 0 || !Array.isArray(next['nodes'])) return out;
  return {
    ...out,
    nodes: nodesOf(next).map((n) => {
      if (!isJsonObject(n) || typeof n['id'] !== 'string' || n['params'] === undefined) return n;
      const params = n['params'];
      const before = prevNodes.get(n['id']);
      if (before === undefined || before['params'] === undefined) return n;
      const beforeParams = before['params'];
      const sameNode = before['type'] === n['type'];
      const kept = restoreIn(params, beforeParams, {
        sameNode,
        topDestination:
          sameNode &&
          DESTINATION_KEYS.every((k) => keyOf(beforeParams, k) === keyOf(params, k)) &&
          upstreamUnchanged(params, next['nodes'], prev['nodes']),
        path: 'params',
        lenient: true,
        depth: 0,
      });
      return kept.ok ? { ...n, params: kept.value } : n;
    }),
  };
}
