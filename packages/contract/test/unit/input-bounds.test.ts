import { describe, expect, it } from 'vitest';
import { EventsQuery } from '../../src/events.js';
import { GatewayKeyInput } from '../../src/gateway-keys.js';
import { SubjectErasureRequest } from '../../src/retention.js';
import { SampleCreateRequest } from '../../src/samples.js';
import { PutSecretRequest } from '../../src/secrets.js';
import { flagsNeeded } from '../../src/template-manifest.js';
import { WaitEventRequest } from '../../src/waitpoints.js';
import { WorkflowDefinition } from '../../src/workflows.js';

/** An object `levels` containers deep, built without recursion. */
function nested(levels: number): Record<string, unknown> {
  let v: unknown = 1;
  for (let i = 1; i < levels; i += 1) v = [v];
  return { v };
}

describe('contract input bounds', () => {
  it('REQ-235: the event filter takes every workflow id a definition takes', () => {
    const id = 'w'.repeat(150);
    const def = {
      id,
      name: 'n',
      trigger: { type: 'manual' },
      entry: 'a',
      limits: { max_steps: 1 },
      nodes: [{ id: 'a', type: 'delay', params: { seconds: 1 }, next: null }],
    };
    expect(WorkflowDefinition.safeParse(def).success).toBe(true);
    expect(EventsQuery.safeParse({ workflow_id: id }).success).toBe(true);
    expect(EventsQuery.safeParse({ workflow_id: '' }).success).toBe(false);
  });

  it('REQ-423: a non-numeric monthly budget is a validation issue, not a throw', () => {
    const input = { label: 'l', routes: ['openai/gpt'], rpm_limit: 10 };
    expect(GatewayKeyInput.safeParse({ ...input, monthly_budget_micros: '0' }).success).toBe(true);
    const bad = GatewayKeyInput.safeParse({ ...input, monthly_budget_micros: 'abc' });
    expect(bad.success).toBe(false);
    expect(
      GatewayKeyInput.safeParse({ ...input, monthly_budget_micros: '1000000000001' }).success,
    ).toBe(false);
  });

  it('REQ-423: a gateway key route takes a model with an @ version, as a connection serves it', () => {
    const input = { label: 'l', rpm_limit: 10, monthly_budget_micros: '0' };
    expect(GatewayKeyInput.safeParse({ ...input, routes: ['conn/chat@v1'] }).success).toBe(true);
    expect(GatewayKeyInput.safeParse({ ...input, routes: ['conn@x/chat'] }).success).toBe(false);
  });

  it('REQ-267: an erasure subject with an unpaired surrogate is refused; a pair is kept', () => {
    expect(SubjectErasureRequest.safeParse({ subject: 'a\ud800b', confirm: true }).success).toBe(
      false,
    );
    expect(SubjectErasureRequest.safeParse({ subject: 'b\udc00a', confirm: true }).success).toBe(
      false,
    );
    const pair = SubjectErasureRequest.safeParse({ subject: 'x\u{1F600}y', confirm: true });
    expect(pair.data?.subject).toBe('x\u{1F600}y');
  });

  it('REQ-223: a secret value with an unpaired surrogate is refused; a pair is kept', () => {
    expect(PutSecretRequest.safeParse({ value: 'a\ud800b' }).success).toBe(false);
    expect(PutSecretRequest.safeParse({ value: '\u{1F600}' }).data?.value).toBe('\u{1F600}');
  });

  it('REQ-334: deeply nested sample data is a validation issue about depth, not a throw', () => {
    const res = SampleCreateRequest.safeParse({ name: 's', data: nested(20_000) });
    expect(res.success).toBe(false);
    expect(res.error?.issues[0]?.message).toContain('nested');
    expect(SampleCreateRequest.safeParse({ name: 's', data: nested(10) }).success).toBe(true);
  });

  it('REQ-284: a wait payload nested past the depth cap is refused before it is stored', () => {
    const req = (payload: Record<string, unknown>) =>
      WaitEventRequest.safeParse({ name: 'paid', key: 'k', payload });
    expect(req(nested(64)).success).toBe(true);
    const deep = req(nested(8_000));
    expect(deep.success).toBe(false);
    expect(deep.error?.issues[0]?.message).toContain('nested');
  });

  it('REQ-507: ai_cache and ai_routes add the flags publish checks them under', () => {
    const needed = flagsNeeded({
      trigger: { type: 'manual' },
      nodes: [],
      ai_cache: true,
      ai_routes: { ask: 'support' },
    }).map((n) => n.flag);
    expect(needed).toEqual(['RELAY_AI_CACHE', 'RELAY_PROVIDER_CONNECTIONS']);
    expect(flagsNeeded({ trigger: { type: 'manual' }, nodes: [] })).toEqual([]);
  });
});
