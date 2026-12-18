// @vitest-environment jsdom
import '../support/dom.js';
import type { WorkflowDefinition } from '@relay/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type JSX } from 'react';
import { describe, expect, it } from 'vitest';
import { createApiClient } from '../../src/api/api-fetch.js';
import { ApiProvider } from '../../src/api/api-context.js';
import { createSessionStore } from '../../src/api/session-store.js';
import { createTokenStore } from '../../src/api/token-store.js';
import { createQueryClient } from '../../src/app/query-client.js';
import { SessionsContext } from '../../src/app/shell.js';
import { TestPanel, type SimulationResult } from '../../src/simulator/test-panel.js';
import { fakeFetch, json } from '../support/fake-api.js';

const WF = 'wf_proto';
const OUT = { category: 'refund' };
const DEF: WorkflowDefinition = {
  id: WF,
  name: 'Proto',
  trigger: { type: 'manual' },
  entry: '__proto__',
  limits: { max_steps: 20, timeout_seconds: 60, max_ai_tokens: 1000 },
  nodes: [
    {
      id: '__proto__',
      type: 'ai',
      params: {
        prompt: 'p',
        output_schema: {
          type: 'object',
          properties: { category: { type: 'string' } },
          required: ['category'],
        },
      },
      next: 'gate',
    },
    { id: 'gate', type: 'approval', params: { message: 'ok?' }, next: null },
  ],
};
const GATED: WorkflowDefinition = {
  ...DEF,
  entry: '__proto__',
  nodes: [{ id: '__proto__', type: 'approval', params: { message: 'ok?' }, next: null }],
};

const EVENTS = [
  {
    type: 'step',
    seq: 1,
    node_id: '__proto__',
    node_type: 'ai',
    attempt: 1,
    status: 'succeeded',
    input: {},
    output: OUT,
    sent: [],
    at_ms: 1,
  },
  { type: 'end', status: 'succeeded', node_id: '__proto__', steps_executed: 1, at_ms: 2 },
];

function Holder({ definition }: { definition: WorkflowDefinition }): JSX.Element {
  const [result, setResult] = useState<SimulationResult | null>(null);
  return (
    <TestPanel
      definition={definition}
      saved={definition}
      workflowId={WF}
      selected={null}
      result={result}
      onResult={setResult}
    />
  );
}

function renderPanel(definition: WorkflowDefinition) {
  window.sessionStorage.removeItem('relay.token');
  const tokens = createTokenStore(window.sessionStorage);
  const fake = fakeFetch({
    'GET /ops/flags': () => json(200, { profile: 'graded', flags: [] }),
    'GET /catalog': () => json(200, { nodes: [], triggers: [] }),
    'POST /sandbox/simulate': () =>
      new Response(EVENTS.map((e) => `${JSON.stringify(e)}\n`).join(''), {
        status: 200,
        headers: { 'content-type': 'application/x-ndjson' },
      }),
  });
  const client = createApiClient({ fetch: fake.fetch, tokens });
  render(
    <ApiProvider services={{ client, tokens }}>
      <QueryClientProvider client={createQueryClient()}>
        <SessionsContext value={createSessionStore()}>
          <Holder definition={definition} />
        </SessionsContext>
      </QueryClientProvider>
    </ApiProvider>,
  );
  return { calls: fake.calls, user: userEvent.setup() };
}

describe('a step with the id __proto__ in the simulation panel (REQ-335)', () => {
  it('REQ-335: a pin set on a __proto__ step is sent with the next run', async () => {
    const { calls, user } = renderPanel(DEF);
    const panel = await screen.findByRole('region', { name: 'Simulation' });
    await user.click(await within(panel).findByRole('button', { name: 'Run with sample' }));
    await user.click(await within(panel).findByRole('button', { name: "Pin __proto__'s output" }));
    await within(panel).findByRole('region', { name: 'Pinned outputs' });
    await user.click(within(panel).getByRole('button', { name: 'Run with sample' }));
    const runs = () => calls.filter((c) => c.method === 'POST');
    await waitFor(() => {
      expect(runs()).toHaveLength(2);
    });
    const body: unknown = JSON.parse(runs()[1]?.body ?? 'null');
    const pins: unknown =
      typeof body === 'object' && body !== null && 'pins' in body ? body.pins : null;
    expect(typeof pins === 'object' && pins !== null && Object.hasOwn(pins, '__proto__')).toBe(
      true,
    );
    expect(Object.getOwnPropertyDescriptor(pins, '__proto__')?.value).toEqual(OUT);
  });

  it('REQ-335: an unset __proto__ gate shows Approve', async () => {
    renderPanel(GATED);
    const panel = await screen.findByRole('region', { name: 'Simulation' });
    expect(
      await within(panel).findByRole('combobox', { name: 'Simulated decision for __proto__' }),
    ).toHaveValue('approve');
  });
});
