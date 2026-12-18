/**
 * A Slack or Teams link page (REQ-461, REQ-462) waiting on a provider sign-in. The provider's
 * callback lands on the console root, so the page is held in this tab's sessionStorage until
 * the signed-in shell opens it once. A password sign-in never leaves the page and needs none.
 */
import { guardStorage } from '../api/tab-storage.js';

const KEY = 'relay.pending-chat-link';
const ROUTE = /^#\/link\/(?:slack|teams)\/[A-Za-z0-9_-]{1,200}$/u;
const tab = guardStorage(() => window.sessionStorage);

/** Called as a provider sign-in starts; anything but a chat link page is left alone. */
export function rememberChatLink(): void {
  const hash = window.location.hash;
  if (ROUTE.test(hash)) tab.setItem(KEY, hash);
}

/** The waiting link page, once: a reload after it opened doesn't send the person back. */
export function takeChatLink(): string | null {
  const hash = tab.getItem(KEY);
  if (hash === null) return null;
  tab.removeItem(KEY);
  return ROUTE.test(hash) ? hash : null;
}
