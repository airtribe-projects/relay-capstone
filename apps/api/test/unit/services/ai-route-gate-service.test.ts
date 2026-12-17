import { describe, expect, it } from 'vitest';
import { dropExceedsGate } from '../../../src/services/ai-route-gate-service.js';

describe('route gate threshold', () => {
  it('REQ-501: the drop is compared unrounded, with slack only for floating-point error', () => {
    // 3/3 to 2/3 loses 33.33... points: past a gate of 33.3, within one of 33.34.
    expect(dropExceedsGate(2 / 3 - 1, 33.3)).toBe(true);
    expect(dropExceedsGate(2 / 3 - 1, 33.34)).toBe(false);
    // 6/6 to 5/6 loses 16.66... points: within a gate of 16.68.
    expect(dropExceedsGate(5 / 6 - 1, 16.68)).toBe(false);
    expect(dropExceedsGate(5 / 6 - 1, 16.6)).toBe(true);
    // 3/5 to 2/5 floats as 19.999...; a gate of exactly 20 still passes it.
    expect(dropExceedsGate(0.4 - 0.6, 20)).toBe(false);
    expect(dropExceedsGate(0.6 - 0.4, 0)).toBe(false);
  });
});
