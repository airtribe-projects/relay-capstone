import { CREDENTIAL_HEADER, REDACTED } from '@relay/contract';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Object keys sorted at every depth; arrays keep their order. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (!isRecord(value)) return value;
  const keys = Object.keys(value).sort();
  return Object.fromEntries(keys.map((k) => [k, sorted(value[k])]));
}

/** What `relay pull` writes, so a pull of the same version gives the same bytes (REQ-502). */
export function stableJson(value: unknown): string {
  return `${JSON.stringify(sorted(value), null, 2)}\n`;
}

const compact = (value: unknown): string => JSON.stringify(sorted(value));

/** A key's own value only: a missing "constructor" is missing, not Object's. */
const own = (record: Record<string, unknown>, key: string): unknown =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/**
 * The file's secrets replaced as the api redacts a read (REQ-045): `trigger.secret` and
 * credential headers in node params. The server never returns a secret, so this is the only
 * fair comparison, and it keeps a local secret out of the printed diff.
 */
export function redactLocal(definition: Record<string, unknown>): Record<string, unknown> {
  const trigger = definition['trigger'];
  const nodes = definition['nodes'];
  return {
    ...definition,
    ...(isRecord(trigger) && trigger['secret'] !== undefined
      ? { trigger: { ...trigger, secret: REDACTED } }
      : {}),
    ...(Array.isArray(nodes) ? { nodes: nodes.map(redactNode) } : {}),
  };
}

// The api's rule (apps/api/src/lib/redact.ts): `headers` and `header` groups at any depth, an
// agent tool's `request.headers` included, hidden whole past the depth cap.
const HEADER_GROUPS: ReadonlySet<string> = new Set(['headers', 'header']);
const MAX_DEPTH = 64;

function redactHeadersIn(value: unknown, depth: number): unknown {
  if (depth > MAX_DEPTH) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => redactHeadersIn(v, depth + 1));
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, v]) => {
      if (!HEADER_GROUPS.has(key) || !isRecord(v)) return [key, redactHeadersIn(v, depth + 1)];
      const group = Object.entries(v).map(([name, h]) => [
        name,
        CREDENTIAL_HEADER.test(name) ? REDACTED : redactHeadersIn(h, depth + 2),
      ]);
      return [key, Object.fromEntries(group)];
    }),
  );
}

function redactNode(node: unknown): unknown {
  if (!isRecord(node) || node['params'] === undefined) return node;
  return { ...node, params: redactHeadersIn(node['params'], 0) };
}

/** Nodes keyed by id, so reordering the node list is no change (as REQ-221's diff). */
function keyed(definition: unknown): unknown {
  if (!isRecord(definition) || !Array.isArray(definition['nodes'])) return definition;
  // Own entries, so an id like "__proto__" is a node and not the object's prototype.
  const byId = Object.fromEntries(
    definition['nodes'].flatMap((node: unknown) =>
      isRecord(node) && typeof node['id'] === 'string' ? [[node['id'], node]] : [],
    ),
  );
  return { ...definition, nodes: byId };
}

/**
 * What redaction hides in the file, by path (nodes by id): the values a deploy compared on
 * redacted forms can't see, so a change to any of them has to be sent regardless.
 */
export function hiddenValues(definition: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const walk = (raw: unknown, shown: unknown, path: string): void => {
    if (shown === REDACTED && raw !== REDACTED) {
      out[path] = raw;
    } else if (isRecord(raw) && isRecord(shown)) {
      for (const key of Object.keys(raw)) walk(raw[key], own(shown, key), `${path}.${key}`);
    } else if (Array.isArray(raw) && Array.isArray(shown)) {
      raw.forEach((v: unknown, i) => {
        walk(v, shown[i], `${path}.${String(i)}`);
      });
    }
  };
  walk(keyed(definition), keyed(redactLocal(definition)), '');
  return out;
}

/** `+ path: value`, `- path: value` and `~ path: before -> after`, one per change, by path. */
export function diffLines(from: unknown, to: unknown): string[] {
  const out: string[] = [];
  const walk = (a: unknown, b: unknown, path: readonly string[]): void => {
    if (compact(a) === compact(b)) return;
    const at = path.join('.') || '(root)';
    if (a === undefined) out.push(`+ ${at}: ${compact(b)}`);
    else if (b === undefined) out.push(`- ${at}: ${compact(a)}`);
    else if (isRecord(a) && isRecord(b)) {
      const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
      for (const k of keys) walk(own(a, k), own(b, k), [...path, k]);
    } else out.push(`~ ${at}: ${compact(a)} -> ${compact(b)}`);
  };
  walk(keyed(from), keyed(to), []);
  return out;
}
