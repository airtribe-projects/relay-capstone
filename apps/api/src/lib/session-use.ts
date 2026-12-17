import { AsyncLocalStorage } from 'node:async_hooks';

/** The session a request's own lookup found, held until its answer shows whether it was allowed. */
export interface SessionUseSlot {
  sessionId: string | null;
}

const slots = new AsyncLocalStorage<SessionUseSlot>();

/** Runs `fn` (a request's hooks and handler) with `slot` open for the session it looks up. */
export function withSessionUseSlot<T>(slot: SessionUseSlot, fn: () => T): T {
  return slots.run(slot, fn);
}

/**
 * Notes the session a lookup found for the response hook to count. False when no route opened a
 * slot, so the caller counts the use itself.
 */
export function noteSessionUse(sessionId: string): boolean {
  const slot = slots.getStore();
  if (slot === undefined) return false;
  slot.sessionId = sessionId;
  return true;
}
