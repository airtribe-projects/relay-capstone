// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useBilling } from '../../../src/hooks/use-billing.js';
import { apiError } from '../../support/fake-api.js';
import { hookHarness } from '../../support/hook-harness.js';

afterEach(() => {
  vi.useRealTimers();
  window.sessionStorage.clear();
});

describe('checkout polling (REQ-774)', () => {
  it('REQ-774: back from Checkout, a billing read that keeps failing still stops asking after a minute', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const h = hookHarness({ 'GET /billing': () => apiError(500, 'internal', 'down') });
    renderHook(() => useBilling(true), { wrapper: h.wrapper });
    for (let s = 0; s < 180; s += 5) {
      await act(() => vi.advanceTimersByTimeAsync(5_000));
    }
    const reads = h.calls.filter((c) => c.path === '/billing').length;
    expect(reads).toBeLessThanOrEqual(14);
  });
});
