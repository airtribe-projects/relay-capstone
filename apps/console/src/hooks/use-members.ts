import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { use, useCallback, useMemo } from 'react';
import type {
  InviteCreated,
  InviteWrite,
  WorkspaceMember,
  WorkspaceMembers,
  WorkspaceRole,
} from '@relay/contract';
import { useApi } from '../api/api-context.js';
import { probeSession } from '../api/session-probe.js';
import { actorName, type ActorType } from '../app/actor-name.js';
import { moveCacheToWorkspace } from '../app/query-client.js';
import { MEMBER_INVITATION } from '../app/settings.js';
import { SessionsContext } from '../app/shell.js';
import { useSessionUserId } from '../app/use-signed-in.js';
import { queryKeys } from './query-keys.js';

const MEMBERS = '/workspace/members';

export type MemberChange = { member: WorkspaceMember; role: WorkspaceRole | null };

/** The workspace roster (REQ-435); admins and owners only, so a 403 is an answer, not a fault. */
export function useMembers(enabled = true) {
  const { client } = useApi();
  return useQuery({
    queryKey: queryKeys.members(),
    enabled,
    queryFn: async ({ signal }) =>
      (await client.request<WorkspaceMembers>(MEMBERS, { signal, cookieOnly: true })).body,
  });
}

/**
 * Names for who changed something (REQ-444): the roster's emails, read only by owners and admins,
 * so anyone else sees "another member". `enabled` is false where the reader can't ask.
 */
export function useActorName(enabled = true): (id: string | null, type?: ActorType) => string {
  const members = useMembers(enabled);
  const me = useSessionUserId();
  const roster = useMemo(
    () => new Map((members.data?.members ?? []).map((m) => [m.user_id, m.email])),
    [members.data],
  );
  // Until the roster settles a member would read "another member", then change under the reader.
  const pending = enabled && members.isPending;
  return useCallback(
    (id: string | null, type?: ActorType) => actorName(id, type ?? null, me, roster, pending),
    [me, roster, pending],
  );
}

/** A role change, or removal when `role` is null; `done` runs once the roster and audit reread. */
export function useMemberChange(done: (change: MemberChange) => void) {
  const { client, workspace } = useApi();
  const cache = useQueryClient();
  const sessions = use(SessionsContext);
  // The shell reads the role from the session, so a change to one's own membership rereads it.
  const rereadSession = async ({ member, role }: MemberChange): Promise<void> => {
    const now = sessions?.get();
    if (now?.status !== 'signed_in' || now.session.user.id !== member.user_id) return;
    const removed = role === null;
    // The workspace just left answers 404 or 403, so the reread lets the api pick where to go.
    if (removed && workspace !== undefined && workspace.get() !== null) {
      workspace.clear();
      moveCacheToWorkspace(cache, null);
    }
    const state = await probeSession(client);
    // An api out of reach keeps the session as it was; every request is still checked. After a
    // removal that answer means no workspace serves this session, so it goes back to sign-in.
    if (state.status !== 'token_only') sessions?.set(state);
    else if (removed) sessions?.ended();
  };
  return useMutation({
    mutationFn: async ({ member, role }: MemberChange) => {
      const path = `${MEMBERS}/${encodeURIComponent(member.user_id)}`;
      await client.request(
        path,
        role === null
          ? { method: 'DELETE', cookieOnly: true }
          : { method: 'PATCH', body: { role }, cookieOnly: true },
      );
    },
    onSuccess: async (_data, change) => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: queryKeys.members() }),
        cache.invalidateQueries({ queryKey: queryKeys.audit() }),
        rereadSession(change),
      ]);
      done(change);
    },
  });
}

/**
 * Issues an invitation. `visit` is read when the request starts, and `received` gets the token
 * with that visit before the audit reread, so the page shows it only to the visit that asked.
 */
export function useInviteMember<Visit>(
  visit: () => Visit,
  received: (invite: InviteCreated, sentDuring: Visit) => void,
) {
  const { client } = useApi();
  const cache = useQueryClient();
  return useMutation({
    ...MEMBER_INVITATION,
    mutationFn: async (body: InviteWrite) => {
      const sentDuring = visit();
      const { body: invite } = await client.request<InviteCreated>('/workspace/invites', {
        method: 'POST',
        body,
        cookieOnly: true,
      });
      received(invite, sentDuring);
    },
    onSuccess: () => cache.invalidateQueries({ queryKey: queryKeys.audit() }),
  });
}
