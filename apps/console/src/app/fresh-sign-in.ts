/**
 * Marks a sign-in that just happened in this tab, so the shell can ask people in more than one
 * org which one to open (REQ-731). A password sign-in stays on the page, so memory is enough and
 * nothing is stored; a provider sign-in leaves the page and comes back, so it is held in
 * sessionStorage (per tab) until the shell reads it.
 */
import { guardStorage } from '../api/tab-storage.js';
import { markTwoStepCheck } from './two-step-prompt.js';

const KEY = 'relay.fresh-sign-in';
let freshHere = false;
const tab = guardStorage(() => window.sessionStorage);

export function markFreshSignIn(leavingThePage = false): void {
  freshHere = true;
  if (leavingThePage) tab.setItem(KEY, '1');
  // Every sign-in path comes through here, so the two-step guide gets its own mark (REQ-799).
  markTwoStepCheck(leavingThePage);
}

/** A pure read, so a render can call it twice (StrictMode) and get the same answer. */
export function isFreshSignIn(): boolean {
  return freshHere || tab.getItem(KEY) === '1';
}

/** Spends the mark once the shell has asked, so a reload doesn't ask again. */
export function clearFreshSignIn(): void {
  freshHere = false;
  tab.removeItem(KEY);
}
