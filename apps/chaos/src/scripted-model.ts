import { readdirSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { Logger } from 'pino';

/**
 * The demo's scripted model (REQ-509, D-1711): an OpenAI-compatible chat endpoint that answers
 * an `ai` step of a showcase template with that template's own sample answer. It never makes an
 * answer up: a prompt that matches no template step, or matches no sample, is refused with a 422,
 * which fails the step. The engine still checks every answer against the step's schema, and the
 * input guard still runs before any call, so both do their real work on the demo.
 */
export const SCRIPTED_MODEL = 'relay-demo-scripted';

export const PLACEHOLDER = /\{\{\s*([^}]+?)\s*\}\}/g;
const MAX_BODY_BYTES = 256 * 1024;

interface Sample {
  readonly name: string;
  /** The prompt with this sample's trigger values as literals; null if one of them is missing. */
  readonly pattern: RegExp | null;
  readonly answer: unknown;
}

interface ScriptedStep {
  readonly templateId: string;
  readonly nodeId: string;
  readonly pattern: RegExp;
  readonly samples: readonly Sample[];
}

export type ScriptedAnswer =
  | { readonly ok: true; readonly answer: unknown; readonly step: string; readonly sample: string }
  | {
      readonly ok: false;
      readonly code: 'no_step' | 'no_sample' | 'ambiguous';
      readonly message: string;
    };

export const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Own data properties only, on arrays too, as the engine resolves a template path. */
export function lookup(root: unknown, path: readonly string[]): unknown {
  let at = root;
  for (const key of path) {
    const own =
      typeof at === 'object' && at !== null ? Object.getOwnPropertyDescriptor(at, key) : undefined;
    if (own === undefined || !('value' in own)) return undefined;
    at = own.value;
  }
  return at;
}

/**
 * The prompt as a pattern: a placeholder becomes the literal `fill` returns for its path, or any
 * text where `fill` gives undefined. Null when `fill` gives null, so the pattern can never fit.
 */
function promptPattern(
  prompt: string,
  fill: (path: string) => string | null | undefined,
): RegExp | null {
  let source = '';
  let last = 0;
  for (const match of prompt.matchAll(PLACEHOLDER)) {
    const literal = fill(match[1] ?? '');
    if (literal === null) return null;
    source += escape(prompt.slice(last, match.index));
    source += literal === undefined ? '[\\s\\S]*?' : escape(literal);
    last = match.index + match[0].length;
  }
  return new RegExp(`^${source}${escape(prompt.slice(last))}$`);
}

// The template engine's own rendering of a scalar: strings as they are, other values as JSON.
export const rendered = (v: unknown): string | undefined =>
  v === undefined ? undefined : typeof v === 'string' ? v : JSON.stringify(v);

/** Every `ai` step of the given template manifests that has at least one sample answer. */
export function scriptFromManifests(manifests: readonly unknown[]): readonly ScriptedStep[] {
  const steps: ScriptedStep[] = [];
  for (const m of manifests) {
    if (!isRecord(m) || !isRecord(m['definition'])) continue;
    const def = m['definition'];
    const templateId = typeof m['id'] === 'string' ? m['id'] : String(def['id']);
    const nodes = Array.isArray(def['nodes']) ? def['nodes'] : [];
    const samples = Array.isArray(m['samples']) ? m['samples'] : [];
    for (const node of nodes) {
      if (!isRecord(node) || node['type'] !== 'ai' || !isRecord(node['params'])) continue;
      const prompt = node['params']['prompt'];
      if (typeof prompt !== 'string' || typeof node['id'] !== 'string') continue;
      const nodeId = node['id'];
      // Every placeholder a wildcard: does this prompt come from this step at all.
      const pattern = promptPattern(prompt, () => undefined);
      if (pattern === null) continue;
      const answers: Sample[] = [];
      for (const s of samples) {
        if (!isRecord(s) || !isRecord(s['fixtures'])) continue;
        const ai = s['fixtures']['ai'];
        const own = isRecord(ai) ? ai[nodeId] : undefined;
        if (!isRecord(own) || !('answer' in own)) continue;
        const body = lookup(s['fixtures'], ['trigger', 'body']);
        // The sample's own trigger values as literals, so a value holding the text between two
        // placeholders can't shift where the next one starts; earlier steps' outputs match anything.
        const samplePattern = promptPattern(prompt, (path) => {
          const parts = path.split('.');
          if (parts[0] !== 'trigger' || parts[1] !== 'body') return undefined;
          return rendered(lookup(body, parts.slice(2))) ?? null;
        });
        answers.push({
          name: typeof s['name'] === 'string' ? s['name'] : '(unnamed)',
          pattern: samplePattern,
          answer: own['answer'],
        });
      }
      if (answers.length > 0)
        steps.push({
          templateId,
          nodeId,
          pattern,
          samples: answers,
        });
    }
  }
  return steps;
}

/** Every `templates/<id>/manifest.json` that marks itself a showcase. */
export function loadShowcaseManifests(templatesDir: string): readonly unknown[] {
  const manifests: unknown[] = [];
  for (const entry of readdirSync(templatesDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = `${templatesDir}/${entry.name}/manifest.json`;
    let raw: string;
    try {
      raw = readFileSync(file, 'utf8');
    } catch (err) {
      // Only a folder with no manifest is skipped; one that can't be read would drop a showcase.
      if (err instanceof Error && 'code' in err && err.code === 'ENOENT') continue;
      throw new Error(`cannot read showcase manifest ${file}`, { cause: err });
    }
    // A broken manifest stops the controller: skipping it would leave a showcase failing every run.
    const manifest: unknown = JSON.parse(raw);
    if (isRecord(manifest) && isRecord(manifest['showcase'])) manifests.push(manifest);
  }
  return manifests;
}

export const loadShowcaseScript = (templatesDir: string): readonly ScriptedStep[] =>
  scriptFromManifests(loadShowcaseManifests(templatesDir));

/**
 * The sample answer for a resolved prompt. A sample fits when every `trigger.body` value the
 * prompt quotes is that sample's value; other placeholders (earlier steps' outputs) match
 * anything. Two fitting samples with different answers are refused rather than picked between.
 */
export function answerFor(script: readonly ScriptedStep[], prompt: string): ScriptedAnswer {
  const fits: { step: ScriptedStep; sample: Sample }[] = [];
  let stepMatched = false;
  for (const step of script) {
    if (!step.pattern.test(prompt)) continue;
    stepMatched = true;
    for (const sample of step.samples) {
      if (sample.pattern?.test(prompt) === true) fits.push({ step, sample });
    }
  }
  if (!stepMatched)
    return { ok: false, code: 'no_step', message: 'no showcase step has this prompt' };
  const first = fits[0];
  if (first === undefined)
    return {
      ok: false,
      code: 'no_sample',
      message: 'the scripted demo model only answers the showcase samples; this input matches none',
    };
  const answer = JSON.stringify(first.sample.answer);
  if (fits.some((f) => JSON.stringify(f.sample.answer) !== answer))
    return {
      ok: false,
      code: 'ambiguous',
      message: 'samples with different answers fit this input',
    };
  return {
    ok: true,
    answer: first.sample.answer,
    step: `${first.step.templateId}/${first.step.nodeId}`,
    sample: first.sample.name,
  };
}

/** The resolved prompt: the first user message, which the engine sends after its system wrapper. */
export function promptOf(body: unknown): string | undefined {
  if (!isRecord(body) || !Array.isArray(body['messages'])) return undefined;
  for (const msg of body['messages']) {
    if (isRecord(msg) && msg['role'] === 'user' && typeof msg['content'] === 'string')
      return msg['content'];
  }
  return undefined;
}

export interface ScriptedModelOptions {
  readonly script: readonly ScriptedStep[];
  readonly host: string;
  readonly port: number;
  readonly log: Logger;
}

export function send(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
): void {
  // A sample with no body answers null, the same as its replay from the ledger.
  const text = JSON.stringify(body ?? null);
  res.writeHead(status, {
    ...headers,
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

const refuse = (res: ServerResponse, status: number, type: string, message: string): void => {
  send(res, status, { error: { type, message } });
};

/** The JSON body; with `optional`, no body at all reads as undefined rather than bad JSON. */
export async function readBody(req: IncomingMessage, optional = false): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw new RangeError('body too large');
    chunks.push(buf);
  }
  if (optional && size === 0) return undefined;
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function scriptedModel(opts: ScriptedModelOptions) {
  let server: Server | undefined;
  let calls = 0;

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const path = (req.url ?? '').split('?')[0];
    if (req.method === 'GET' && path === '/health') {
      send(res, 200, { status: 'ok', model: SCRIPTED_MODEL, steps: opts.script.length });
      return;
    }
    if (req.method !== 'POST' || path !== '/v1/chat/completions') {
      refuse(res, 404, 'not_found', 'only POST /v1/chat/completions');
      return;
    }
    let body: unknown;
    try {
      body = await readBody(req);
    } catch {
      refuse(res, 400, 'invalid_request', 'body must be JSON under 256 KiB');
      return;
    }
    const prompt = promptOf(body);
    if (prompt === undefined) {
      refuse(res, 400, 'invalid_request', 'no user message');
      return;
    }
    const found = answerFor(opts.script, prompt);
    if (!found.ok) {
      opts.log.warn({ code: found.code }, 'scripted model refused a prompt');
      refuse(res, 422, found.code, found.message);
      return;
    }
    calls++;
    const content = JSON.stringify(found.answer);
    const promptTokens = Math.ceil(prompt.length / 4);
    const completionTokens = Math.ceil(content.length / 4);
    opts.log.info({ step: found.step, sample: found.sample }, 'scripted model answered');
    send(res, 200, {
      id: `chatcmpl-scripted-${String(calls)}`,
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: SCRIPTED_MODEL,
      choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: promptTokens + completionTokens,
      },
    });
  }

  return {
    start(): Promise<number> {
      return new Promise((resolve, reject) => {
        const s = createServer((req, res) => {
          handle(req, res).catch((err: unknown) => {
            opts.log.error({ err }, 'scripted model failed');
            if (!res.headersSent) refuse(res, 500, 'internal', 'scripted model failed');
          });
        });
        s.once('error', reject);
        s.listen(opts.port, opts.host, () => {
          server = s;
          const address = s.address();
          resolve(typeof address === 'object' && address !== null ? address.port : opts.port);
        });
      });
    },
    stop(): Promise<void> {
      return new Promise((resolve) => {
        if (server === undefined) {
          resolve();
          return;
        }
        server.close(() => {
          resolve();
        });
      });
    },
  };
}
