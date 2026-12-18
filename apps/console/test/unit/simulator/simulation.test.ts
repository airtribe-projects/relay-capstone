import type { SimulationEvent, WorkflowDefinition } from '@relay/contract';
import { describe, expect, it } from 'vitest';
import {
  type AiSetting,
  aiSteps,
  approvalSteps,
  buildRequest,
  describeEvent,
  emptySettings,
  LIVE_SIMULATION_NOTICE,
  overlayOf,
  pinnableOutput,
  SIMULATION_NOTICE,
  type TestSettings,
} from '../../../src/simulator/simulation.js';

const DEF: WorkflowDefinition = {
  id: 'wf_t',
  name: 'T',
  trigger: { type: 'manual' },
  entry: 'classify',
  limits: { max_steps: 20, timeout_seconds: 60, max_ai_tokens: 1000 },
  nodes: [
    {
      id: 'classify',
      type: 'ai',
      params: {
        prompt: 'p',
        output_schema: {
          type: 'object',
          properties: { category: { type: 'string', enum: ['refund', 'other'] } },
          required: ['category'],
        },
      },
      next: 'route',
    },
    {
      id: 'route',
      type: 'condition',
      params: { left: '{{nodes.classify.output.category}}', op: 'equals', right: 'refund' },
      on_true: 'gate',
      on_false: 'tell',
    },
    { id: 'gate', type: 'approval', params: { message: 'ok?' }, next: 'tell' },
    { id: 'tell', type: 'notify', params: { channel: 'c', message: 'm' }, next: null },
  ],
};

const settings = (over: Partial<TestSettings> = {}): TestSettings => ({
  ...emptySettings(),
  ...over,
});

function step(
  seq: number,
  node_id: string,
  node_type: string,
  status: 'succeeded' | 'failed' | 'retry' | 'waiting',
  output?: unknown,
): Extract<SimulationEvent, { type: 'step' }> {
  return {
    type: 'step',
    seq,
    node_id,
    node_type,
    attempt: 1,
    status,
    input: {},
    ...(output === undefined ? {} : { output }),
    sent: [],
    at_ms: seq * 10,
  };
}

describe('simulation request', () => {
  it('REQ-335: run with sample sends the draft and the trigger body, with no other fixtures', () => {
    const r = buildRequest(DEF, settings({ triggerText: '{"message":"hi"}' }), { kind: 'run' });
    expect(r).toEqual({
      ok: true,
      body: { definition: DEF, trigger: { body: { message: 'hi' } } },
    });
  });

  it('REQ-335: a trigger body that is not a JSON object is refused before any call', () => {
    const bad = buildRequest(DEF, settings({ triggerText: '{' }), { kind: 'run' });
    expect(bad.ok ? '' : bad.message).toMatch(/^The trigger body isn't JSON/);
    expect(buildRequest(DEF, settings({ triggerText: '[1]' }), { kind: 'run' })).toEqual({
      ok: false,
      message: 'The trigger body must be a JSON object, like {"message": "hi"}.',
    });
  });

  it('REQ-335: test up to here stops after the chosen step', () => {
    const r = buildRequest(DEF, settings(), { kind: 'up_to', node: 'gate' });
    expect(r).toMatchObject({ ok: true, body: { stop_after: 'gate' } });
  });

  it('REQ-335: simulated approvals and AI answers become fixtures for steps that exist', () => {
    const r = buildRequest(
      DEF,
      settings({
        approvals: { gate: 'reject', gone: 'reject' },
        ai: {
          classify: { custom: true, answerText: '{"category":"refund"}', malformedOnce: true },
          gone: { custom: false, answerText: '', malformedOnce: true },
        },
      }),
      { kind: 'run' },
    );
    expect(r).toMatchObject({
      ok: true,
      body: {
        approvals: { gate: 'reject' },
        ai: { classify: { answer: { category: 'refund' }, malformed_once: true } },
      },
    });
  });

  it('REQ-335: the schema-built answer sends no answer, and approve is the default left out', () => {
    const r = buildRequest(
      DEF,
      settings({
        approvals: { gate: 'approve' },
        ai: { classify: { custom: false, answerText: '{"x":1}', malformedOnce: false } },
      }),
      { kind: 'run' },
    );
    expect(r).toEqual({ ok: true, body: { definition: DEF, trigger: { body: {} } } });
  });

  it('REQ-335: an AI answer that is not JSON names its step', () => {
    const r = buildRequest(
      DEF,
      settings({ ai: { classify: { custom: true, answerText: 'nope', malformedOnce: false } } }),
      { kind: 'run' },
    );
    expect(r.ok ? '' : r.message).toMatch(/^classify's answer isn't JSON/);
  });

  it('REQ-335: test this step pins earlier steps to their last output, so only it runs fresh', () => {
    const last = [
      step(1, 'classify', 'ai', 'succeeded', { category: 'refund' }),
      step(2, 'route', 'condition', 'succeeded', { result: true }),
      step(3, 'tell', 'notify', 'succeeded', { ok: true }),
    ];
    const r = buildRequest(DEF, settings(), { kind: 'step', node: 'tell', last });
    expect(r).toMatchObject({
      ok: true,
      body: { stop_after: 'tell', pins: { classify: { category: 'refund' } } },
    });
    // The step under test and the ones pins can't replace aren't pinned.
    if (r.ok) expect(Object.keys(r.body.pins ?? {})).toEqual(['classify']);
  });

  it('REQ-335: test this step runs the chosen step fresh even if pinned, and drops deleted steps', () => {
    const r = buildRequest(DEF, settings({ pins: { tell: { ok: false } } }), {
      kind: 'step',
      node: 'tell',
      last: [step(1, 'gone', 'notify', 'succeeded', { ok: true })],
    });
    expect(r).toEqual({
      ok: true,
      body: { definition: DEF, trigger: { body: {} }, stop_after: 'tell' },
    });
  });

  it('REQ-335: an empty trigger body is sent as {}', () => {
    expect(buildRequest(DEF, settings({ triggerText: '  ' }), { kind: 'run' })).toMatchObject({
      ok: true,
      body: { trigger: { body: {} } },
    });
  });

  it('REQ-335: a pin the author set wins over the last output', () => {
    const r = buildRequest(DEF, settings({ pins: { classify: { category: 'other' } } }), {
      kind: 'step',
      node: 'tell',
      last: [step(1, 'classify', 'ai', 'succeeded', { category: 'refund' })],
    });
    expect(r).toMatchObject({ ok: true, body: { pins: { classify: { category: 'other' } } } });
  });

  it('REQ-335: test this step replays only steps the last run took before it, never later ones', () => {
    const last = [
      step(1, 'classify', 'ai', 'succeeded', { category: 'refund' }),
      step(2, 'tell', 'notify', 'succeeded', { ok: true }),
      step(3, 'later', 'notify', 'succeeded', { ok: true }),
    ];
    const def: WorkflowDefinition = {
      ...DEF,
      nodes: [
        ...DEF.nodes,
        { id: 'later', type: 'notify', params: { channel: 'c', message: 'm' }, next: null },
      ],
    };
    const r = buildRequest(def, settings({ pins: { later: { ok: false } } }), {
      kind: 'step',
      node: 'tell',
      last,
    });
    // `later` ran after `tell` last time, so its old output is no replay; the author's pin stays.
    expect(r).toMatchObject({ ok: true });
    expect(r.ok && r.body.pins).toEqual({ classify: { category: 'refund' }, later: { ok: false } });
    const unpinned = buildRequest(def, settings(), { kind: 'step', node: 'tell', last });
    expect(unpinned.ok && unpinned.body.pins).toEqual({ classify: { category: 'refund' } });
  });

  it('REQ-335: a step with the id __proto__ keeps its reject, AI answer and pin', () => {
    const def: WorkflowDefinition = {
      ...DEF,
      entry: '__proto__',
      nodes: [
        { id: '__proto__', type: 'approval', params: { message: 'ok?' }, next: 'classify' },
        ...DEF.nodes,
      ],
    };
    // Built with fromEntries, as a literal `__proto__:` key would set the prototype instead.
    const approvals = Object.fromEntries<'approve' | 'reject'>([['__proto__', 'reject']]);
    const r = buildRequest(def, settings({ approvals }), { kind: 'run' });
    expect(r.ok && JSON.stringify(r.body.approvals)).toBe('{"__proto__":"reject"}');

    const aiDef: WorkflowDefinition = {
      ...DEF,
      nodes: DEF.nodes.map((n) => (n.id === 'classify' ? { ...n, id: '__proto__' } : n)),
    };
    const ai = Object.fromEntries<AiSetting>([
      ['__proto__', { custom: true, answerText: '{"category":"other"}', malformedOnce: false }],
    ]);
    const pins = Object.fromEntries<Record<string, unknown>>([
      ['__proto__', { category: 'refund' }],
    ]);
    const withAi = buildRequest(aiDef, settings({ ai }), { kind: 'run' });
    expect(withAi.ok && JSON.stringify(withAi.body.ai)).toBe(
      '{"__proto__":{"answer":{"category":"other"}}}',
    );
    const withPin = buildRequest(aiDef, settings({ pins }), { kind: 'run' });
    expect(withPin.ok && JSON.stringify(withPin.body.pins)).toBe(
      '{"__proto__":{"category":"refund"}}',
    );
  });

  it('REQ-335: a live run neither reads nor sends AI fixtures, but keeps the other settings', () => {
    const s = settings({
      approvals: { gate: 'reject' },
      ai: { classify: { custom: true, answerText: 'not json', malformedOnce: true } },
    });
    expect(buildRequest(DEF, s, { kind: 'run' }).ok).toBe(false);
    expect(buildRequest(DEF, s, { kind: 'run' }, true)).toEqual({
      ok: true,
      body: { definition: DEF, trigger: { body: {} }, approvals: { gate: 'reject' } },
    });
  });

  it('REQ-335: lists the AI and approval steps that take a choice', () => {
    expect(aiSteps(DEF).map((n) => n.id)).toEqual(['classify']);
    expect(approvalSteps(DEF).map((n) => n.id)).toEqual(['gate']);
  });
});

describe('simulation overlay and words', () => {
  const events: SimulationEvent[] = [
    step(1, 'classify', 'ai', 'succeeded', { category: 'refund' }),
    step(2, 'route', 'condition', 'succeeded'),
    // As the simulator sends it: a gate has no step event before its decision.
    { type: 'approval', node_id: 'gate', message: 'ok?', decision: 'reject', at_ms: 40 },
    { type: 'end', status: 'cancelled', node_id: 'gate', steps_executed: 3, at_ms: 40 },
  ];

  it('REQ-335: the canvas overlay shows each step, a rejected gate as cancelled', () => {
    expect(overlayOf(events).steps).toEqual([
      {
        step_seq: 1,
        node_id: 'classify',
        type: 'ai',
        status: 'succeeded',
        output: { category: 'refund' },
      },
      { step_seq: 2, node_id: 'route', type: 'condition', status: 'succeeded', output: null },
      { step_seq: 3, node_id: 'gate', type: 'approval', status: 'cancelled', output: null },
    ]);
  });

  it('REQ-335: an approved gate waits, then succeeds, as one step', () => {
    const approved: SimulationEvent[] = [
      step(1, 'classify', 'ai', 'succeeded'),
      { type: 'approval', node_id: 'gate', message: 'm', decision: 'approve', at_ms: 1 },
      step(2, 'gate', 'approval', 'succeeded'),
    ];
    expect(overlayOf(approved, 2).steps.map((s) => [s.node_id, s.step_seq, s.status])).toEqual([
      ['classify', 1, 'succeeded'],
      ['gate', 2, 'waiting'],
    ]);
    expect(overlayOf(approved).steps.map((s) => [s.node_id, s.status])).toEqual([
      ['classify', 'succeeded'],
      ['gate', 'succeeded'],
    ]);
  });

  it("REQ-335: retries and a delay's wait stay one step, so no card says it ran twice", () => {
    const steps = overlayOf([
      step(1, 'pause', 'delay', 'waiting'),
      step(1, 'pause', 'delay', 'succeeded'),
      step(2, 'tell', 'notify', 'retry'),
      step(2, 'tell', 'notify', 'retry'),
    ]).steps;
    expect(steps.map((s) => [s.node_id, s.status])).toEqual([
      ['pause', 'succeeded'],
      ['tell', 'retry_wait'],
    ]);
  });

  it('REQ-335: every result is worded as what would happen', () => {
    const words = events.map((e) => describeEvent(e));
    expect(words).toEqual([
      'classify would succeed.',
      'route would succeed.',
      'gate would be rejected (simulated decision).',
      'The run would be cancelled after 3 steps.',
    ]);
    expect(
      describeEvent({
        ...step(1, 'tell', 'notify', 'failed'),
        error: { code: 'upstream_http', message: 'HTTP 500' },
      }),
    ).toBe('tell would fail: HTTP 500.');
    expect(describeEvent(step(1, 'gate', 'approval', 'waiting'))).toBe(
      'gate would wait for approval.',
    );
    expect(describeEvent({ ...step(1, 'classify', 'ai', 'succeeded'), pinned: true })).toBe(
      'classify would use its pinned output.',
    );
    expect(
      describeEvent({
        type: 'end',
        status: 'stopped',
        node_id: 'gate',
        steps_executed: 3,
        at_ms: 1,
      }),
    ).toBe('Stopped after gate, as asked.');
    expect(
      describeEvent({ type: 'end', status: 'budget_exceeded', steps_executed: 9, at_ms: 1 }),
    ).toBe(
      'The simulation stopped early: it reached its limit of 500 events, 5 seconds or 256 KiB.',
    );
  });

  it('REQ-335: a budget stop names the limits the simulation ran under', () => {
    const live = {
      code: 'budget_exceeded',
      message: 'The simulation stopped at its limit of 500 events, 120000 ms or 262144 bytes',
    };
    expect(
      describeEvent({
        type: 'end',
        status: 'budget_exceeded',
        steps_executed: 2,
        at_ms: 120_000,
        error: live,
      }),
    ).toBe(
      'The simulation stopped early: it reached its limit of 500 events, 120 seconds or 256 KiB.',
    );
  });

  it('REQ-335: the live notice says the model is called and can be billed', () => {
    expect(LIVE_SIMULATION_NOTICE).toMatch(/^Simulation/);
    expect(LIVE_SIMULATION_NOTICE).toMatch(/call the model and can be billed/);
    expect(LIVE_SIMULATION_NOTICE).not.toMatch(/no model is called/);
  });

  it('REQ-335: the notice makes no durability claim', () => {
    expect(SIMULATION_NOTICE).toMatch(/^Simulation/);
    expect(SIMULATION_NOTICE).not.toMatch(
      /exactly.once|effectively.once|durab|guarantee|recover|safe to/i,
    );
  });
});

describe('pinnable outputs', () => {
  it('REQ-335: only a succeeded step with an object output on a pinnable type can be pinned', () => {
    expect(pinnableOutput(step(1, 'classify', 'ai', 'succeeded', { a: 1 }))).toEqual({ a: 1 });
    expect(pinnableOutput(step(1, 'classify', 'ai', 'failed', { a: 1 }))).toBeNull();
    expect(pinnableOutput(step(1, 'classify', 'ai', 'succeeded', [1]))).toBeNull();
    expect(pinnableOutput(step(1, 'route', 'condition', 'succeeded', { result: true }))).toBeNull();
    expect(
      pinnableOutput({ type: 'end', status: 'succeeded', steps_executed: 1, at_ms: 1 }),
    ).toBeNull();
  });

  it("REQ-344: only an agent's final turn can be pinned, never a turn in between or a tool call", () => {
    const final = { status: 'final', turn: 2, result: { decision: 'deny' } };
    expect(pinnableOutput(step(3, 'agent', 'agent', 'succeeded', final))).toEqual(final);
    const call = { status: 'tool_call', turn: 1, tool: 'lookup_order', arguments: {} };
    expect(pinnableOutput(step(1, 'agent', 'agent', 'succeeded', call))).toBeNull();
    const tool = { status: 'tool_result', http_status: 200, body: {} };
    expect(pinnableOutput(step(2, 'agent', 'agent_tool', 'succeeded', tool))).toBeNull();
  });
});
