import { hashKey } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { queryKeys } from '../../../src/hooks/query-keys.js';

describe('examples list key (REQ-346)', () => {
  it('REQ-346: a workflow whose id is "examples" never shares the examples list cache entry', () => {
    expect(hashKey(queryKeys.examples())).not.toBe(hashKey(queryKeys.workflow('examples')));
    // Still under workflows, so refreshing the lists refreshes the example tags too.
    expect(queryKeys.examples()[0]).toBe(queryKeys.workflows()[0]);
  });
});
