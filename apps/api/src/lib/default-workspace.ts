import type { MyOrg, MyWorkspace } from '@relay/db';

/**
 * The workspace a multi-mode session acts in when its request names none (REQ-718): the last
 * used one, else the first active one in the order the switcher lists orgs. `relay_my_orgs` marks
 * a workspace last used only while it is active, so an archived one never wins.
 */
export function defaultWorkspaceIn(orgs: readonly MyOrg[]): MyWorkspace | null {
  const live = orgs.flatMap((o) => o.workspaces.filter((w) => !w.archived));
  return live.find((w) => w.lastUsed) ?? live[0] ?? null;
}
