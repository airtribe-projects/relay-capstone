import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RedactedDefinition, type Run } from '@relay/contract';
import { loadCorpus, type Corpus } from '../../../examples/support-triage/corpus.js';
import { runTriageEval } from '../../../examples/support-triage/eval.js';

// `pnpm eval:triage` (REQ-116) against a stubbed fetch, and their
// `--out` check, which runs before any setup or network.
const REPO = fileURLToPath(new URL('../../../', import.meta.url));
const API = 'http://127.0.0.1:8080';
const WORLD = 'http://127.0.0.1:9210';
const T0 = '2026-12-17T00:00:00.000Z';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const seeds: unknown = JSON.parse(readFileSync(`${REPO}pack/data/seed_workflows.json`, 'utf8'));
const seed: unknown =
  isRecord(seeds) && Array.isArray(seeds['workflows'])
    ? seeds['workflows'].find((w: unknown) => isRecord(w) && w['id'] === 'wf_support_triage')
    : undefined;
if (!isRecord(seed) || !isRecord(seed['trigger'])) throw new Error('no support triage seed');
const definition = RedactedDefinition.parse({
  ...seed,
  trigger: { ...seed['trigger'], secret: '[Redacted]' },
});

const full = loadCorpus();
const firstCase = full.cases[0];
if (firstCase === undefined) throw new Error('empty corpus');
const corpus: Corpus = { workflow: full.workflow, cases: [firstCase], expected: full.expected };

const run = (status: Run['status'], approvalId: string | null): Run => ({
  run_id: 'run_1',
  workflow_id: 'wf_support_triage',
  workflow_name: 'Support triage',
  status,
  trigger_type: 'webhook',
  input: {},
  error: null,
  current_node_id: status === 'waiting_approval' ? 'refund_gate' : null,
  steps_executed: 1,
  max_steps: 50,
  ai_tokens_used: 0,
  cancel_requested_at: null,
  created_at: T0,
  started_at: T0,
  finished_at: null,
  duration_ms: null,
  definition,
  steps: [
    {
      step_seq: 1,
      node_id: 'refund_gate',
      type: 'approval',
      status: approvalId === null ? 'succeeded' : 'waiting',
      attempt: 1,
      input: {},
      output: null,
      error: null,
      attempts: [],
      tokens: null,
      idempotency_key: null,
      approval_id: approvalId,
      next_attempt_at: null,
      resume_at: null,
      started_at: T0,
      finished_at: null,
      duration_ms: null,
    },
  ],
});

/** A stand-in api and mock world: `runAt(n)` answers the n-th GET of the run, from 1. */
function stub(runAt: (n: number) => Response) {
  const calls: string[] = [];
  let reads = 0;
  vi.stubGlobal('fetch', (input: string, init?: RequestInit) => {
    const call = `${init?.method ?? 'GET'} ${input}`;
    calls.push(call);
    const json = (body: unknown, status = 200) => Promise.resolve(Response.json(body, { status }));
    if (call === `POST ${WORLD}/admin/reset`) return json({});
    if (call === `GET ${WORLD}/admin/ledger`) return json({ entries: [] });
    if (call.startsWith(`POST ${API}/hooks/`))
      return json({ run_id: 'run_1', status: 'queued' }, 202);
    if (call === `GET ${API}/runs/run_1`) return Promise.resolve(runAt(++reads));
    if (call.startsWith('POST ')) return json({});
    return json({ error: 'not found' }, 404);
  });
  return calls;
}

const target = {
  apiUrl: API,
  mockWorldUrl: WORLD,
  token: 'tok',
  hookSecret: 'whsec',
  secrets: { RELAY_DEMO_TOKEN: 'tok', AI_API_KEY: 'key' },
  pollMs: 1,
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('eval:triage cleanup (REQ-116)', () => {
  it('REQ-116: the eval rejects the gate named by the run’s waiting step, without the pending list', async () => {
    const calls = stub((n) =>
      Response.json(n <= 2 ? run('waiting_approval', 'apr_7') : run('failed', null)),
    );
    await runTriageEval(corpus, target);
    expect(calls).toContain(`POST ${API}/approvals/apr_7/reject`);
    expect(calls.some((c) => c.includes('/approvals?'))).toBe(false);
  });

  it('REQ-116: a run whose final read fails is cancelled, since it may still be waiting', async () => {
    const calls = stub((n) =>
      n === 1
        ? Response.json(run('succeeded', null))
        : Response.json({ error: 'x' }, { status: 500 }),
    );
    await runTriageEval(corpus, target);
    expect(calls).toContain(`POST ${API}/runs/run_1/cancel`);
  });
});

describe('the eval scripts’ --out check (REQ-101, REQ-116)', () => {
  it.each([
    ['REQ-101', 'examples/nl-eval/run.ts', 'eval:nl'],
    ['REQ-116', 'examples/support-triage/run-eval.ts', 'eval:triage'],
  ])(
    '%s: %s with --out and no file name exits 2 before any setup',
    (_req, script, name) => {
      const env = { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '' };
      const out = spawnSync(
        process.execPath,
        ['--conditions=@relay/source', '--import', 'tsx', script, '--out'],
        { cwd: REPO, env, encoding: 'utf8', timeout: 60_000 },
      );
      expect(out.stderr).toContain(`${name}: --out needs a file name`);
      expect(out.status).toBe(2);
    },
    60_000,
  );
});
