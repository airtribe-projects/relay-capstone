import { describe, expect, it } from 'vitest';
import { PutSecretRequest } from '../../src/secrets.js';

describe('secret values (REQ-223)', () => {
  it('REQ-223: a value with an unpaired surrogate is refused, since it would not decrypt to itself', () => {
    expect(PutSecretRequest.safeParse({ value: 'key-\uD83D' }).success).toBe(false);
    expect(PutSecretRequest.safeParse({ value: '\uDE00tail' }).success).toBe(false);
    expect(PutSecretRequest.safeParse({ value: 'key-\uD83D\uDE00' }).success).toBe(true);
  });
});
