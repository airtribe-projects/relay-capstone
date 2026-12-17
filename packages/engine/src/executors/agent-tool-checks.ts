import { isJsonObject } from '../json-object.js';
import {
  CREDENTIAL_TRANSPORT_RULE,
  credentialTransportOk,
} from '../secrets/credential-transport.js';
import type { AgentParamProblem, AgentTool, HttpAgentTool } from './agent-params.js';

// The contract's CREDENTIAL_HEADER, kept here because the contract imports the engine, not back.
const CREDENTIAL_HEADER =
  /^(authorization|proxy-authorization|cookie|x-relay-secret|x-api-key|api-key)$/i;
// What withQuery can put in a query string; anything else it would leave out.
const QUERY_TYPES: ReadonlySet<unknown> = new Set(['string', 'number', 'integer', 'boolean']);

function isQueryScalar(value: unknown): boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

/** Whether every value an argument schema accepts is one the query can carry. */
function queryEncodable(schema: unknown): boolean {
  if (!isJsonObject(schema)) return false;
  const type = schema['type'];
  if (typeof type === 'string') return QUERY_TYPES.has(type);
  if (Array.isArray(type)) return type.length > 0 && type.every((t) => QUERY_TYPES.has(t));
  if (Object.hasOwn(schema, 'const')) return isQueryScalar(schema['const']);
  const values = schema['enum'];
  return Array.isArray(values) && values.length > 0 && values.every(isQueryScalar);
}

function credentialHeader(tool: HttpAgentTool): string | undefined {
  return Object.keys(tool.headers).find((h) => CREDENTIAL_HEADER.test(h));
}

/** The patterns a tool's schema accepts argument names by, compiled as Ajv compiles them. */
export function argumentPatterns(inputSchema: Readonly<Record<string, unknown>>): RegExp[] {
  const patterns = inputSchema['patternProperties'];
  return isJsonObject(patterns) ? Object.keys(patterns).map((p) => new RegExp(p, 'u')) : [];
}

/**
 * Publish's checks on tools that readAgentParams leaves to publish, so a snapshot published
 * before them still plans: a credential goes only over a transport that protects it, and a GET
 * tool's every argument fits its query (REQ-286).
 */
export function agentToolPublishProblems(tools: readonly AgentTool[]): AgentParamProblem[] {
  const problems: AgentParamProblem[] = [];
  for (const tool of tools) {
    if (tool.kind !== 'http') continue;
    const at = `tools.${tool.name}`;
    const header = credentialHeader(tool);
    if (header !== undefined && !credentialTransportOk(tool.url))
      problems.push({
        path: `${at}.request.url`,
        message: `a tool that sends ${header} needs ${CREDENTIAL_TRANSPORT_RULE} in url`,
      });
    if (tool.method !== 'GET') continue;
    for (const keyword of ['properties', 'patternProperties'] as const) {
      const schemas = tool.inputSchema[keyword];
      if (!isJsonObject(schemas)) continue;
      for (const [name, schema] of Object.entries(schemas))
        if (!queryEncodable(schema))
          problems.push({
            path: `${at}.input_schema.${keyword}.${name}`,
            message:
              'a GET tool sends its arguments as the query, so each is a string, number, integer or boolean',
          });
    }
    // As a named argument may not, a pattern may not admit a key the url's query already sets.
    const fixed = [...new URL(tool.url).searchParams.keys()];
    for (const pattern of argumentPatterns(tool.inputSchema))
      for (const name of fixed.filter((k) => pattern.test(k)))
        problems.push({
          path: `${at}.request.url`,
          message: `the url's query already sets "${name}", which pattern ${pattern.source} also admits as an argument`,
        });
  }
  return problems;
}

/**
 * Why a planned tool call can't go out, or null. Publish refuses both cases; this stops a
 * snapshot published before it did, before anything is sent.
 */
export function unsendableToolCall(
  tool: HttpAgentTool,
  args: Readonly<Record<string, unknown>>,
): { readonly code: 'invalid_url' | 'invalid_params'; readonly message: string } | null {
  const header = credentialHeader(tool);
  if (header !== undefined && !credentialTransportOk(tool.url))
    return {
      code: 'invalid_url',
      message: `tool ${tool.name} sends ${header}, which needs ${CREDENTIAL_TRANSPORT_RULE}; nothing was sent`,
    };
  if (tool.method !== 'GET') return null;
  const nested = Object.keys(args).find((k) => !isQueryScalar(args[k]));
  if (nested !== undefined)
    return {
      code: 'invalid_params',
      message: `tool ${tool.name} is a GET, and its argument "${nested}" isn't a string, number or boolean the query can carry; nothing was sent`,
    };
  // Publish refuses a pattern that admits a fixed query key; an older snapshot fails here.
  const fixed = new URL(tool.url).searchParams;
  const repeated = Object.keys(args).find((k) => fixed.has(k));
  return repeated === undefined
    ? null
    : {
        code: 'invalid_params',
        message: `tool ${tool.name} sets "${repeated}" in its url's query, and the call gives it as an argument too; nothing was sent`,
      };
}
