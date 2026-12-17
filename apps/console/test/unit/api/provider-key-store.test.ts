import { describe, expect, it } from 'vitest';
import { createProviderKeyStore } from '../../../src/api/provider-key-store.js';

describe('provider key store (REQ-653)', () => {
  it('REQ-653: with storage blocked the key lives in memory only, so forgetting it succeeds', () => {
    const store = createProviderKeyStore(null);
    store.set('sk-throwaway-1234');
    expect(store.get()).toBe('sk-throwaway-1234');
    expect(store.clear()).toBe(true);
    expect(store.get()).toBeNull();
  });

  it('REQ-653: storage that refuses every read holds no copy the page can use, so forgetting the memory copy succeeds', () => {
    const refused = (): never => {
      throw new Error('SecurityError');
    };
    const refusing: Storage = {
      length: 0,
      clear: refused,
      getItem: refused,
      key: refused,
      removeItem: refused,
      setItem: refused,
    };
    const store = createProviderKeyStore(refusing);
    store.set('sk-throwaway-1234');
    expect(store.get()).toBe('sk-throwaway-1234');
    expect(store.clear()).toBe(true);
    expect(store.get()).toBeNull();
  });

  it('REQ-653: once storage refuses a write, the memory copy is the key, not an older stored one', () => {
    const held = new Map<string, string>([['relay.addons.provider_key', 'sk-old-key']]);
    const full: Storage = {
      get length() {
        return held.size;
      },
      clear: () => {
        held.clear();
      },
      getItem: (k) => held.get(k) ?? null,
      key: () => null,
      removeItem: (k) => {
        held.delete(k);
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    const store = createProviderKeyStore(full);
    store.set('sk-new-key');
    expect(store.get()).toBe('sk-new-key');
    store.set('sk-newer-key');
    expect(store.get()).toBe('sk-newer-key');
    expect(store.clear()).toBe(true);
    expect(store.get()).toBeNull();
  });
});
