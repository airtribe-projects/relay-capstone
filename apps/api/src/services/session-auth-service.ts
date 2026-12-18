import type { MyOrg, SessionRepository } from '@relay/db';
import { defaultWorkspaceIn } from '../lib/default-workspace.js';
import type { WorkspaceRole } from '@relay/contract';
import type { AccessResolver } from '../lib/permissions.js';
import type { Cache } from '@relay/platform';
import type { SessionVerifier } from '../lib/session-token.js';
import type { Logger } from '../observability/logger.js';
import type { SessionLifetimes } from './login-service.js';

/** `last_seen_at` moves at most once a minute per session, so a busy console isn't a hot row. */
export const SESSION_TOUCH_DEBOUNCE_SECONDS = 60;

// Only for finding whose session it is: the workspace's own idle and absolute limits are checked
// once a workspace is chosen. Ten years, so make_interval stays in range.
const ANY_IDLE_SECONDS = 10 * 365 * 24 * 3600;

/**
 * The role a sign-in answers (REQ-359): in multi mode the one in the workspace a request that
 * names none lands in (D-3231), since sign-in runs outside any workspace; else the served one.
 */
export async function signInRole(
  sessions: SessionVerifier,
  access: Pick<AccessResolver, 'accessOf'>,
  userId: string,
): Promise<WorkspaceRole | null> {
  if (sessions.defaultWorkspace !== undefined) {
    return (await sessions.defaultWorkspace(userId))?.role ?? null;
  }
  return (await access.accessOf(userId))?.role ?? null;
}

export interface SessionAuthDeps {
  readonly sessions: Pick<SessionRepository, 'findActive' | 'touch'>;
  /** Process-local activity stamps. Session validity is read from Postgres. */
  readonly lastTouch: Cache<number>;
  readonly idleSeconds: number;
  readonly lifetimesFor?: () => Promise<SessionLifetimes>;
  readonly requiresTotpEnrolment?: SessionVerifier['requiresTotpEnrolment'];
  readonly logger: Pick<Logger, 'warn'>;
  /** Stores a user's last used workspace (REQ-731); multi mode only. */
  readonly rememberWorkspace?: {
    readonly store: (userId: string, workspaceId: string) => Promise<void>;
    /** Process-local: when each user's workspace was last stored, for the debounce. */
    readonly last: Cache<string>;
    /** The user's orgs as `/me/orgs` reads them, for a request that names no workspace. */
    readonly orgs?: (userId: string) => Promise<readonly MyOrg[]>;
  };
  /** For tests; Date.now otherwise. */
  readonly now?: () => number;
}

/**
 * The session lookup behind the platform hook. Every request reads the row, so a logout or a
 * revoke (deleting the row) takes effect on the next request. The idle clock moves at most
 * once a minute, so a session can outlive its idle limit by up to that minute.
 */
export function createSessionAuth(deps: SessionAuthDeps): SessionVerifier {
  const now = deps.now ?? Date.now;
  const { lastTouch } = deps;
  return {
    ...(deps.requiresTotpEnrolment === undefined
      ? {}
      : { requiresTotpEnrolment: deps.requiresTotpEnrolment }),
    ...(deps.rememberWorkspace === undefined
      ? {}
      : {
          rememberWorkspace(userId: string, workspaceId: string) {
            const remember = deps.rememberWorkspace;
            // At most one write per user a minute, whichever workspace: two tabs on two
            // workspaces would otherwise write on every request, and the TTL also bounds how
            // long another process's write can leave this one's view stale.
            if (remember === undefined || remember.last.get(userId) !== undefined) return;
            remember.last.put(userId, workspaceId, SESSION_TOUCH_DEBOUNCE_SECONDS * 1_000);
            remember.store(userId, workspaceId).catch((err: unknown) => {
              deps.logger.warn({ err, user_id: userId }, 'could not remember the last workspace');
            });
          },
        }),
    ...(deps.rememberWorkspace?.orgs === undefined
      ? {}
      : {
          async ownerOf(hash: Buffer) {
            const found = await deps.sessions.findActive(hash, ANY_IDLE_SECONDS);
            return found === null ? null : found.user.id;
          },
          async defaultWorkspace(userId: string) {
            const orgs = deps.rememberWorkspace?.orgs;
            const picked = orgs === undefined ? null : defaultWorkspaceIn(await orgs(userId));
            return picked === null ? null : { workspaceId: picked.workspaceId, role: picked.role };
          },
        }),
    async find(hash) {
      const lifetimes = await deps.lifetimesFor?.();
      const found =
        lifetimes === undefined
          ? await deps.sessions.findActive(hash, deps.idleSeconds)
          : await deps.sessions.findActive(hash, lifetimes.idleSeconds, lifetimes.absoluteSeconds);
      return found === null ? null : { sessionId: found.session.id, userId: found.user.id };
    },
    touch(sessionId) {
      const t = now();
      const prev = lastTouch.get(sessionId);
      if (prev !== undefined && t - prev < SESSION_TOUCH_DEBOUNCE_SECONDS * 1_000) return;
      lastTouch.put(sessionId, t);
      deps.sessions.touch(sessionId, SESSION_TOUCH_DEBOUNCE_SECONDS).then(
        (written) => {
          // Skipped as too soon after an older write elsewhere: keeping this stamp would stack a
          // second debounce on that one and let last_seen_at fall up to two windows behind.
          if (!written && lastTouch.get(sessionId) === t) lastTouch.invalidate(sessionId);
        },
        (err: unknown) => {
          deps.logger.warn({ err, session_id: sessionId }, 'could not record session activity');
        },
      );
    },
  };
}
