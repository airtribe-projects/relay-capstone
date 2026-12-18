import { describe, expect, it } from 'vitest';
import { DomainError } from '@relay/engine';
import { newWorkflowId } from '../../../src/seed/workflow-id.js';

describe('newWorkflowId', () => {
  it('REQ-705: wf_ and a 26-character ULID, ordered by creation time', () => {
    const id = newWorkflowId();
    expect(id).toMatch(/^wf_[0-9A-HJKMNP-TV-Z]{26}$/);
    const zero = Buffer.alloc(10);
    expect(newWorkflowId(0, zero)).toBe(`wf_${'0'.repeat(26)}`);
    expect(newWorkflowId(1_700_000_000_000, zero) < newWorkflowId(1_700_000_000_001, zero)).toBe(
      true,
    );
    expect(newWorkflowId(0, Buffer.alloc(10, 0xff))).toBe(`wf_${'0'.repeat(10)}${'Z'.repeat(16)}`);
  });

  it('REQ-705: ids made in the same millisecond still differ', () => {
    const ids = new Set(Array.from({ length: 1_000 }, () => newWorkflowId(1_700_000_000_000)));
    expect(ids.size).toBe(1_000);
  });

  it('REQ-705: a time outside 48 bits or other than ten random bytes makes no id', () => {
    const zero = Buffer.alloc(10);
    expect(newWorkflowId(2 ** 48 - 1, zero)).toBe(`wf_7${'Z'.repeat(9)}${'0'.repeat(16)}`);
    for (const [now, random] of [
      [2 ** 48, zero],
      [-1, zero],
      [1.5, zero],
      [Number.NaN, zero],
      [0, Buffer.alloc(9)],
      [0, Buffer.alloc(11)],
    ] as const) {
      expect(() => newWorkflowId(now, random)).toThrow(DomainError);
    }
  });
});
