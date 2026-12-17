import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { ApiError } from '../api/api-fetch.js';
import { guardStorage } from '../api/tab-storage.js';

/**
 * When the console offers the guided two-step set-up (REQ-799, D-3171): right after a sign-in in
 * this tab, and whenever a request says the account must turn it on first. Kept apart from the
 * org picker's fresh sign-in mark, which the shell spends as soon as it loads.
 */
const CHECK = 'relay.two-step-check';
const SKIP = 'relay.two-step-skip.';
// Long enough not to nag, short enough to ask again (D-3173).
const SKIP_MS = 14 * 24 * 60 * 60 * 1000;

const tab = guardStorage(() => window.sessionStorage);
const browser = guardStorage(() => window.localStorage);

let checkHere = false;
let showing = false;
// A refusal belongs to the console it was seen in, so one per query client (one per App).
const refused = new WeakSet<QueryClient>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** The 403 for an account that must turn on TOTP before using a shared org (REQ-725). */
export function needsAccountTotp(error: unknown): boolean {
  return (
    error instanceof ApiError && error.status === 403 && error.code === 'totp_enrolment_required'
  );
}

/** A sign-in just happened; a provider sign-in leaves the page, so it is held per tab. */
export function markTwoStepCheck(leavingThePage = false): void {
  checkHere = true;
  if (leavingThePage) tab.setItem(CHECK, '1');
  emit();
}

/** Spends the sign-in mark, and this console's refusal, once the account has been read. */
export function clearTwoStepCheck(client?: QueryClient): void {
  checkHere = false;
  tab.removeItem(CHECK);
  if (client !== undefined) refused.delete(client);
  emit();
}

/** A request was refused until two-step is on: the guide shows, without Skip. */
export function requireTwoStep(client: QueryClient): void {
  if (refused.has(client)) return;
  refused.add(client);
  emit();
}

/** Whether this console has seen a refusal it hasn't yet acted on. */
export function isTwoStepRequired(client: QueryClient): boolean {
  return refused.has(client);
}

/** Whether the guide is on screen, so the org picker waits for it (REQ-731). */
export function setTwoStepShowing(now: boolean): void {
  if (showing === now) return;
  showing = now;
  emit();
}

export function skipTwoStep(userId: string): void {
  browser.setItem(SKIP + userId, new Date().toISOString());
}

/** Opening the guide on purpose clears a skip, so the next sign-in asks as usual. */
export function clearTwoStepSkip(userId: string): void {
  browser.removeItem(SKIP + userId);
}

export function skippedRecently(userId: string): boolean {
  const at = Date.parse(browser.getItem(SKIP + userId) ?? '');
  return Number.isFinite(at) && Date.now() - at < SKIP_MS;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const isChecking = (): boolean => checkHere || tab.getItem(CHECK) === '1';
const isShowing = (): boolean => showing;

export function useTwoStepPrompt(): { check: boolean; required: boolean; showing: boolean } {
  const client = useQueryClient();
  const isRefused = useCallback(() => isTwoStepRequired(client), [client]);
  return {
    check: useSyncExternalStore(subscribe, isChecking),
    required: useSyncExternalStore(subscribe, isRefused),
    showing: useSyncExternalStore(subscribe, isShowing),
  };
}
