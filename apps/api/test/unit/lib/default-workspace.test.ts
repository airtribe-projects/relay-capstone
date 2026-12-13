import { describe, expect, it } from 'vitest';
import type { MyOrg, MyWorkspace } from '@relay/db';
import { defaultWorkspaceIn } from '../../../src/lib/default-workspace.js';

const ws = (workspaceId: string, extra: Partial<MyWorkspace> = {}): MyWorkspace => ({
  workspaceId,
  slug: workspaceId,
  name: workspaceId,
  role: 'viewer',
  archived: false,
  lastUsed: false,
  ...extra,
});
const defaultWorkspaceOf = (orgs: MyOrg[]) => defaultWorkspaceIn(orgs)?.workspaceId ?? null;
const org = (orgId: string, workspaces: MyWorkspace[]): MyOrg => ({
  orgId,
  slug: orgId,
  name: orgId,
  role: 'member',
  personal: false,
  workspaces,
});

describe('the workspace a header-less session acts in (REQ-718)', () => {
  it('REQ-718: the last used workspace wins while it is active', () => {
    const orgs = [org('a', [ws('ws_a1')]), org('b', [ws('ws_b1', { lastUsed: true })])];
    expect(defaultWorkspaceOf(orgs)).toBe('ws_b1');
  });

  it('REQ-718: with no last used one, the first active workspace in the listed org order', () => {
    expect(defaultWorkspaceOf([org('a', [ws('ws_a1')]), org('b', [ws('ws_b1')])])).toBe('ws_a1');
  });

  it('REQ-718: an org with only archived workspaces is passed over, and none at all is null', () => {
    expect(
      defaultWorkspaceOf([org('a', [ws('ws_x', { archived: true })]), org('b', [ws('ws_b')])]),
    ).toBe('ws_b');
    expect(defaultWorkspaceOf([])).toBeNull();
  });
});
