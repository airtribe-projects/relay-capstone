import type { MyOrgs } from '@relay/contract';
import { describe, expect, it } from 'vitest';
import { currentSpace } from '../../../src/hooks/use-org-settings.js';

const ws = (id: string, archived: boolean) => ({
  id,
  slug: id,
  name: id,
  role: 'admin' as const,
  archived,
});
const org = (id: string, workspaces: ReturnType<typeof ws>[]) => ({
  id,
  slug: id,
  name: id,
  role: 'owner' as const,
  personal: false,
  workspaces,
});

describe('current workspace fallback (REQ-731)', () => {
  it('REQ-731: when the last used org has no live workspace, the first org that has one is current', () => {
    const orgs: MyOrgs = {
      orgs: [org('A', [ws('W1', true)]), org('B', [ws('W2', false)])],
      last_used: { org_id: 'A', workspace_id: 'W1' },
      can_create_org: true,
    };
    expect(currentSpace(orgs)).toMatchObject({ org: { id: 'B' }, workspace: { id: 'W2' } });
    // With no live workspace anywhere, the last used org still shows, with none picked.
    const none: MyOrgs = { ...orgs, orgs: [org('A', [ws('W1', true)])] };
    expect(currentSpace(none)).toMatchObject({ org: { id: 'A' }, workspace: null });
  });
});
