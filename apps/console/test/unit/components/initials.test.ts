import { describe, expect, it } from 'vitest';
import { initials } from '../../../src/components/initials.js';

describe('initials (D-2287, D-3135)', () => {
  it('REQ-241: an initial is a whole character, never half of a surrogate pair', () => {
    expect(initials('🚀 Labs')).toBe('🚀L');
    expect(initials('李明')).toBe('李');
    expect(initials('ana.lee@example.com')).toBe('AL');
  });
});
