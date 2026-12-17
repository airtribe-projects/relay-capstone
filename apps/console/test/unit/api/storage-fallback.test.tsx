// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createVisitorStore } from '../../../src/api/demo-visitor-store.js';
import { createTokenStore } from '../../../src/api/token-store.js';
import { createWorkspaceStore } from '../../../src/api/workspace-store.js';
import {
  clearFreshSignIn,
  isFreshSignIn,
  markFreshSignIn,
} from '../../../src/app/fresh-sign-in.js';
import {
  clearTwoStepCheck,
  clearTwoStepSkip,
  skippedRecently,
  skipTwoStep,
  useTwoStepPrompt,
} from '../../../src/app/two-step-prompt.js';

/** A tab whose storage reads but refuses every write, as a full quota does. */
function fullStorage(): Storage {
  const backing = new Map<string, string>([['relay.token', 'old']]);
  return {
    get length() {
      return backing.size;
    },
    key: (i) => [...backing.keys()][i] ?? null,
    getItem: (k) => backing.get(k) ?? null,
    setItem: () => {
      throw new DOMException('full', 'QuotaExceededError');
    },
    removeItem: () => {
      throw new DOMException('full', 'QuotaExceededError');
    },
    clear: () => {
      backing.clear();
    },
  };
}

/** A browser that blocks storage: touching `window.sessionStorage` or `localStorage` throws. */
function blockStorage(): void {
  for (const name of ['sessionStorage', 'localStorage'] as const) {
    vi.spyOn(window, name, 'get').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
  }
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('REQ-038: the tab stores work when browser storage throws', () => {
  it('REQ-038: a token store on full storage keeps the token in memory and still notifies', () => {
    const tokens = createTokenStore(fullStorage());
    const heard = vi.fn();
    tokens.subscribe(heard);
    expect(() => {
      tokens.set('new');
    }).not.toThrow();
    expect(tokens.get()).toBe('new');
    expect(heard).toHaveBeenCalledTimes(1);
    expect(() => {
      tokens.clear();
    }).not.toThrow();
    expect(tokens.get()).toBeNull();
    expect(heard).toHaveBeenCalledTimes(2);
  });

  it('REQ-038: a token store whose storage is blocked works from memory', () => {
    const tokens = createTokenStore(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    expect(tokens.get()).toBeNull();
    tokens.set('t');
    expect(tokens.get()).toBe('t');
  });

  it('REQ-731: a workspace pick on full storage still moves the tab and tells its listeners', () => {
    const workspace = createWorkspaceStore(fullStorage());
    const heard = vi.fn();
    workspace.subscribe(heard);
    expect(() => {
      workspace.set('ws_b');
    }).not.toThrow();
    expect(workspace.get()).toBe('ws_b');
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('REQ-486: a visitor token on full storage keeps its token and expiry together', () => {
    const visitors = createVisitorStore(fullStorage(), () => 0);
    expect(() => {
      visitors.setVisitor('vis', '1970-01-02T00:00:00.000Z');
    }).not.toThrow();
    expect(visitors.get()).toBe('vis');
  });

  it('REQ-038: the fresh sign-in mark works with storage blocked', () => {
    blockStorage();
    expect(() => isFreshSignIn()).not.toThrow();
    expect(() => {
      markFreshSignIn(true);
    }).not.toThrow();
    expect(isFreshSignIn()).toBe(true);
    expect(() => {
      clearFreshSignIn();
    }).not.toThrow();
    expect(isFreshSignIn()).toBe(false);
  });

  it('REQ-799: the two-step prompt renders, skips and clears with storage blocked', () => {
    blockStorage();
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    clearTwoStepCheck(client);
    const { result } = renderHook(() => useTwoStepPrompt(), { wrapper });
    expect(result.current.check).toBe(false);
    skipTwoStep('usr_1');
    expect(skippedRecently('usr_1')).toBe(true);
    clearTwoStepSkip('usr_1');
    expect(skippedRecently('usr_1')).toBe(false);
  });
});
