import { describe, expect, it } from 'vitest';
import { REDACTED } from '@relay/contract';
import { diffLines, redactLocal } from '../../src/definition-json.js';

const agent = (key: string) => ({
  id: 'wf_a',
  trigger: { type: 'manual' },
  nodes: [
    {
      id: 'agent',
      type: 'agent',
      params: {
        prompt: 'p',
        tools: { refund: { request: { url: 'https://x', headers: { 'X-Api-Key': key } } } },
        header: { authorization: key },
        headers: { 'x-extra': { headers: { Authorization: key } } },
      },
    },
  ],
});

describe('local definition redaction (REQ-505)', () => {
  it('REQ-505: credential headers in any header group at any depth stay out of the printed diff', () => {
    const lines = diffLines(redactLocal(agent('sk_old_1')), redactLocal(agent('sk_new_2')));
    expect(lines).toEqual([]);
    const shown = JSON.stringify(redactLocal(agent('sk_new_2')));
    expect(shown).not.toContain('sk_new_2');
    expect(shown).toContain(REDACTED);
  });
});
