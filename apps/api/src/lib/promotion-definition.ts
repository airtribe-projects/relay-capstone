import { CREDENTIAL_HEADER, type PromotedDefinition } from '@relay/contract';
import {
  isConnectionRef,
  isSecretRef,
  isJsonObject,
  templateReferences,
  type WorkflowDefinition,
} from '@relay/engine';

const HEADER_GROUPS = new Set(['headers', 'header']);
/** Query keys that carry a credential when a token travels in the url instead of a header. */
const CREDENTIAL_QUERY =
  /^(api[-_]?key|access[-_]?token|auth[-_]?token|token|key|secret|client[-_]?secret|password|signature|sig)$/i;

type Found = { path: string; message: string };

const TEMPLATE = /\{\{.*?\}\}/gs;

/** A string made only of `{{path}}` references (and spacing), each one a path run data fills. */
function onlyTemplates(v: string): boolean {
  const refs = templateReferences(v);
  return (
    refs.length > 0 &&
    refs.every((r) => r.kind === 'node' || r.kind === 'trigger') &&
    v.replace(TEMPLATE, '').trim() === ''
  );
}

/**
 * A query value fixed in the definition. A value made only of templates is filled from run data,
 * like a paging cursor, so it carries nothing of this deployment's; text beside a template does.
 */
const isLiteral = (v: unknown): boolean =>
  (typeof v === 'string' && v !== '' && !onlyTemplates(v)) || typeof v === 'number';

// Stands in for a template while the url is parsed, so a templated base still parses.
const SLOT = (i: number): string => `relaytemplateslot${String(i)}x`;

/**
 * The url with each template swapped for a placeholder, parsed against a dummy base, and a way to
 * put the templates back into a parsed part. Null when it can't be parsed even then.
 */
function parseTemplated(url: string): { parsed: URL; restore: (part: string) => string } | null {
  const templates: string[] = [];
  const masked = url.replace(TEMPLATE, (t) => {
    templates.push(t);
    return SLOT(templates.length - 1);
  });
  let parsed: URL;
  try {
    parsed = new URL(masked, 'https://template.invalid/');
  } catch {
    return null;
  }
  const restore = (part: string): string =>
    templates.reduce((text, t, i) => text.split(SLOT(i)).join(t), part);
  return { parsed, restore };
}

/** Credential-named keys in a url's query, and a password in its userinfo, templates or not. */
function urlCredentials(url: string, path: string, nodeId: string, out: Found[]): void {
  const read = parseTemplated(url);
  if (read === null) return;
  const { parsed, restore } = read;
  if (parsed.password !== '' || parsed.username !== '')
    out.push({
      path,
      message: `Node ${nodeId} has credentials in its url; use a secret header instead`,
    });
  for (const [key, v] of parsed.searchParams)
    if (CREDENTIAL_QUERY.test(restore(key)) && isLiteral(restore(v)))
      out.push({
        path,
        message: `Node ${nodeId} sends ${restore(key)} in its url query as a value, which a promotion can't carry`,
      });
}

/** Walks params at any depth, so an agent tool's request headers count as much as a node's. */
function walk(value: unknown, path: string, nodeId: string, out: Found[]): void {
  if (Array.isArray(value)) {
    value.forEach((v, i) => {
      walk(v, `${path}.${String(i)}`, nodeId, out);
    });
    return;
  }
  if (!isJsonObject(value)) return;
  for (const [key, v] of Object.entries(value)) {
    const at = `${path}.${key}`;
    if (HEADER_GROUPS.has(key) && isJsonObject(v)) {
      for (const [name, header] of Object.entries(v)) {
        if (!CREDENTIAL_HEADER.test(name)) {
          // A non-credential value can hold a header group of its own, which reads redact too.
          walk(header, `${at}.${name}`, nodeId, out);
          continue;
        }
        if (isSecretRef(header) || isConnectionRef(header)) continue;
        out.push({
          path: `${at}.${name}`,
          message: `Node ${nodeId} sends ${name} as a value; reference a secret or connection so it can be promoted`,
        });
      }
    } else if (key === 'query' && isJsonObject(v)) {
      for (const [name, q] of Object.entries(v))
        if (CREDENTIAL_QUERY.test(name) && isLiteral(q))
          out.push({
            path: `${at}.${name}`,
            message: `Node ${nodeId} sends ${name} in its query as a value, which a promotion can't carry`,
          });
    } else if (key === 'url' && typeof v === 'string') {
      urlCredentials(v, at, nodeId, out);
    } else {
      walk(v, at, nodeId, out);
    }
  }
}

/**
 * Credentials a promotion would carry as values: credential headers (REQ-045's names) at any
 * depth that aren't secret or connection references, credential-named query keys with a fixed
 * value, and userinfo in a url. A promotion carries names only (D-ENV), so the author moves them into a secret first.
 * A value made only of templates passes; text beside a template counts, since it can't be told
 * apart from a token. Other literals, such
 * as a password in a request body or code, travel as the version history shows them.
 */
export function literalCredentials(def: WorkflowDefinition): Found[] {
  const found: Found[] = [];
  def.nodes.forEach((node, i) => {
    walk(node.params, `nodes.${String(i)}.params`, node.id, found);
  });
  return found;
}

/**
 * The trigger without its webhook secret, which is a value and stays in its deployment. The
 * signing secret is a secrets-store name, so it travels and the target must have it.
 */
function promotedTrigger(
  t: WorkflowDefinition['trigger'],
): Omit<WorkflowDefinition['trigger'], 'secret'> {
  const copy = { ...t };
  delete copy.secret;
  return copy;
}

/** The definition as a promotion carries it: the webhook secret stays in its deployment. */
export function withoutTriggerSecret(def: WorkflowDefinition): WorkflowDefinition {
  return { ...def, trigger: promotedTrigger(def.trigger) };
}

/** The bundle's definition in the contract's mutable shape; the stored record stays frozen. */
export function promotedWire(def: WorkflowDefinition): PromotedDefinition {
  return {
    ...def,
    trigger: promotedTrigger(def.trigger),
    limits: { ...def.limits },
    nodes: def.nodes.map((n) =>
      n.params === undefined ? { ...n } : { ...n, params: { ...n.params } },
    ),
  };
}
