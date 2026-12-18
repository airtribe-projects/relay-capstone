import { describe, expect, it } from 'vitest';
import { judge } from '../../src/index.js';
import { answer, catalog, IDENTITY, ORDER_FLOW, refusal } from './support.js';

const echoed = (secret: string) => ({
  ...ORDER_FLOW,
  nodes: ORDER_FLOW.nodes.map((n) =>
    n.id === 'confirm_now' ? { ...n, params: { ...n.params, message: `pw ${secret}` } } : n,
  ),
});

describe('a description secret echoed in an answer (REQ-105)', () => {
  it('REQ-105: an echoed password is refused whether or not JSON escapes its characters, in a workflow and a refusal', () => {
    expect(
      judge(answer(ORDER_FLOW), { catalog, identity: IDENTITY, secrets: ['abc\\def123'] }).ok,
    ).toBe(true);
    for (const secret of ['abc\\def123', 'pa"ss1234word', 'abcdef123456']) {
      const ctx = { catalog, identity: IDENTITY, secrets: [secret] };
      for (const text of [answer(echoed(secret)), refusal({ reason: `needs ${secret}` })]) {
        expect(judge(text, ctx)).toMatchObject({
          ok: false,
          issues: [expect.objectContaining({ code: 'secret_copied' })],
        });
      }
    }
  });

  it('REQ-105: a secret copied into a refusal key is never repeated in an issue path', () => {
    const secret = 'abcd1234efgh5678ijkl';
    const judged = judge(refusal({ [secret]: 1 }), {
      catalog,
      identity: IDENTITY,
      secrets: [secret],
    });
    expect(judged).toMatchObject({
      ok: false,
      issues: [
        expect.objectContaining({ code: 'secret_copied' }),
        expect.objectContaining({ code: 'invalid_shape' }),
      ],
    });
    expect(JSON.stringify(judged)).not.toContain(secret);
  });
});
