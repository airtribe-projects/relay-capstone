// @vitest-environment jsdom
import { cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useSlugState } from '../../../src/hooks/use-org-settings.js';
import { heldResponse, hookHarness } from '../../support/hook-harness.js';

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

describe('slug check (REQ-730)', () => {
  it('REQ-730: a check cancelled by more typing never reads as available', async () => {
    const held = heldResponse();
    const h = hookHarness({
      'GET /slugs/check?kind=org&slug=alpha': () => held.promise,
      'GET /slugs/check?kind=org&slug=beta': () => heldResponse().promise,
    });
    const { result, rerender } = renderHook(({ slug }) => useSlugState('org', slug, null), {
      wrapper: h.wrapper,
      initialProps: { slug: 'alpha' },
    });
    await waitFor(() => {
      expect(h.calls).toHaveLength(1);
    });
    rerender({ slug: 'beta' });
    await new Promise((r) => setTimeout(r, 20));
    rerender({ slug: 'alpha' });
    expect(result.current).toBe('checking');
  });
});
