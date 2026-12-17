/**
 * Browser storage that never throws (REQ-038). A blocked browser throws on reaching
 * `sessionStorage` at all, and a full one on each write; either way the console keeps working
 * for the page's life from memory, as the provider key store does.
 */
export interface TabStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

/** A Storage, or a getter for one, since reading `window.sessionStorage` itself can throw. */
export type StorageSource = Storage | TabStorage | null | (() => Storage);

export function guardStorage(source: StorageSource): TabStorage {
  const open = (): TabStorage | null => (typeof source === 'function' ? source() : source);
  // A key whose last write failed answers from here, so a read never returns the older stored value.
  const memory = new Map<string, string | null>();
  const stored = (key: string, value: string | null): boolean => {
    try {
      const storage = open();
      if (storage === null) return false;
      if (value === null) storage.removeItem(key);
      else storage.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  };
  const write = (key: string, value: string | null): void => {
    if (stored(key, value)) memory.delete(key);
    else memory.set(key, value);
  };
  return {
    getItem: (key) => {
      if (memory.has(key)) return memory.get(key) ?? null;
      try {
        return open()?.getItem(key) ?? null;
      } catch {
        return null;
      }
    },
    setItem: (key, value) => {
      write(key, value);
    },
    removeItem: (key) => {
      write(key, null);
    },
  };
}
