// @vitest-environment jsdom
import '../../support/dom.js';
import { act, cleanup, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyPreference } from '../../../src/app/settings.js';
import { CountUp } from '../../../src/motion/count-up.js';
import { useSwipeApprove } from '../../../src/motion/use-swipe-approve.js';

const frames: FrameRequestCallback[] = [];

beforeEach(() => {
  document.documentElement.dataset.motion = 'full';
  window.matchMedia = vi.fn((query: string) => ({
    matches: query === '(any-pointer: coarse)',
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
});
afterEach(() => {
  cleanup();
  frames.length = 0;
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.motion;
});

const nextFrame = (now: number): void => {
  const pending = frames.splice(0);
  act(() => {
    for (const cb of pending) cb(now);
  });
};

describe('motion turned off mid-gesture (ADR-0005 rule 6)', () => {
  it('REQ-348: a count under way jumps to its value once motion is reduced', () => {
    const view = render(<CountUp value={100} format={String} run />);
    nextFrame(0);
    nextFrame(100);
    expect(view.container.querySelector('[data-counting]')).not.toBeNull();
    document.documentElement.dataset.motion = 'reduced';
    nextFrame(150);
    expect(view.container.querySelector('[data-counting]')).toBeNull();
    expect(view.container).toHaveTextContent('100');
    expect(frames).toHaveLength(0);
  });

  it('REQ-363: Reduced chosen in another tab turns the swipe off on an open card', () => {
    const el = document.createElement('div');
    const { result } = renderHook(() =>
      useSwipeApprove({ current: el }, { enabled: true, onApprove: vi.fn() }),
    );
    expect(result.current.active).toBe(true);
    act(() => {
      applyPreference('motion', 'reduced');
    });
    expect(result.current.active).toBe(false);
  });
});
