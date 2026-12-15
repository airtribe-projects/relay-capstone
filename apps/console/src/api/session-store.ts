import type { AuthMethods, SessionView } from '@relay/contract';

/**
 * Where the console stands on cookie sign-in (REQ-211). An api without sign-in routes (the
 * graded profile, or production with both login flags off) is `token_only`: the v1 token prompt.
 */
export type SessionState =
  | { readonly status: 'checking' }
  | { readonly status: 'token_only' }
  | { readonly status: 'signed_out'; readonly methods: AuthMethods; readonly ended: boolean }
  | {
      readonly status: 'signed_in';
      readonly methods: AuthMethods;
      readonly session: SessionView;
      readonly runEventSession?: string | undefined;
    };

// Arrow-typed members: React's useSyncExternalStore calls get and subscribe detached.
export interface SessionStore {
  get: () => SessionState;
  set: (state: SessionState) => void;
  /** The api refused the cookie (a 401): back to sign-in, saying the session ended. */
  ended: () => void;
  /** Goes up each time a new session starts, so a request can tell which one sent it. */
  generation: () => number;
  subscribe: (listener: () => void) => () => void;
}

// A refresh of the signed-in view keeps the generation; another user or sign-in starts a new one.
const sameSession = (state: SessionState, next: SessionView): boolean =>
  state.status === 'signed_in' &&
  state.session.user.id === next.user.id &&
  state.session.created_at === next.created_at;

/** Session state stays in memory. The credential lives in an HttpOnly cookie. */
export function createSessionStore(): SessionStore {
  const listeners = new Set<() => void>();
  let state: SessionState = { status: 'checking' };
  let generation = 0;
  const set = (next: SessionState): void => {
    if (next.status === 'signed_in' && !sameSession(state, next.session)) generation += 1;
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    get: () => state,
    set,
    generation: () => generation,
    ended: () => {
      if (state.status === 'signed_in')
        set({ status: 'signed_out', methods: state.methods, ended: true });
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
