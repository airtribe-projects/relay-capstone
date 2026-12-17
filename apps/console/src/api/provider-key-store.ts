const KEY = 'relay.addons.provider_key';

/**
 * The caller's own model key for the add-ons (REQ-653): sessionStorage only, so it lives as long
 * as this tab and never reaches another tab, localStorage, a cookie or the server's storage.
 */
export interface ProviderKeyStore {
  get(): string | null;
  set(key: string): void;
  /** False when the tab's storage still holds the key, so the page never says it was forgotten. */
  clear(): boolean;
}

export function createProviderKeyStore(storage: Storage | null): ProviderKeyStore {
  // A browser that refuses storage still works for the page's life: the key stays in memory.
  let memory: string | null = null;
  const safe = <T>(fn: (s: Storage) => T, fallback: T): T => {
    if (storage === null) return fallback;
    try {
      return fn(storage);
    } catch {
      return fallback;
    }
  };
  // Set once a write is refused: storage may still hold an older key, so memory is read instead.
  let memoryOnly = false;
  return {
    get: () => (memoryOnly ? memory : safe((s) => s.getItem(KEY), memory)),
    set: (key) => {
      memory = key;
      if (memoryOnly) return;
      const stored = safe((s) => {
        s.setItem(KEY, key);
        return true;
      }, false);
      if (storage !== null && !stored) {
        memoryOnly = true;
        safe((s) => {
          s.removeItem(KEY);
        }, undefined);
      }
    },
    clear: () => {
      memory = null;
      safe((s) => {
        s.removeItem(KEY);
      }, undefined);
      // Read back rather than trust the removal: a refused one throws, and safe() swallows it.
      // Storage that is absent or refuses reads holds no copy the page can use; memory is cleared.
      return storage === null || safe((s) => s.getItem(KEY) === null, true);
    },
  };
}

/** The tab's own store; null storage where sessionStorage is blocked. */
export function tabProviderKeyStore(): ProviderKeyStore {
  try {
    return createProviderKeyStore(window.sessionStorage);
  } catch {
    // Reading sessionStorage throws where the browser blocks storage.
    return createProviderKeyStore(null);
  }
}
