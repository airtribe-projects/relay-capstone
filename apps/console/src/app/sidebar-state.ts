import { useState } from 'react';

const storageKey = (userId: string): string => `relay.sidebar.${userId}`;

function readCollapsed(userId: string | null): boolean {
  if (userId === null) return false;
  try {
    return window.localStorage.getItem(storageKey(userId)) === 'collapsed';
  } catch {
    // Storage can be off (a locked-down browser); the sidebar then just starts expanded.
    return false;
  }
}

/**
 * Whether this person keeps the sidebar as an icon rail (D-3133), saved per user in this
 * browser. Read while rendering, so the first paint already has it and nothing flashes; another
 * user signing in on the same tab reads their own.
 */
export function useSidebarCollapsed(
  userId: string | null,
): [collapsed: boolean, setCollapsed: (collapsed: boolean) => void] {
  const [state, setState] = useState(() => ({ userId, collapsed: readCollapsed(userId) }));
  let current = state;
  if (state.userId !== userId) {
    current = { userId, collapsed: readCollapsed(userId) };
    setState(current);
  }
  return [
    current.collapsed,
    (collapsed) => {
      setState({ userId, collapsed });
      if (userId === null) return;
      try {
        if (collapsed) window.localStorage.setItem(storageKey(userId), 'collapsed');
        else window.localStorage.removeItem(storageKey(userId));
      } catch {
        // Not saved: the choice holds for this visit only.
      }
    },
  ];
}
