import { describe, expect, it, vi } from 'vitest';
import type { MyOrg } from '@relay/db';
import { createMemoryCache } from '../../../src/adapters/memory-cache.js';
import {
  createSessionAuth,
  signInRole,
  type SessionAuthDeps,
} from '../../../src/services/session-auth-service.js';

const ORGS: MyOrg[] = [
  {
    orgId: 'org_a',
    slug: 'a',
    name: 'A',
    role: 'member',
    personal: false,
    workspaces: [
      {
        workspaceId: 'ws_1',
        slug: 'one',
        name: 'One',
        role: 'viewer',
        archived: false,
        lastUsed: false,
      },
      {
        workspaceId: 'ws_2',
        slug: 'two',
        name: 'Two',
        role: 'approver',
        archived: false,
        lastUsed: true,
      },
    ],
  },
];

function auth(orgs?: (userId: string) => Promise<readonly MyOrg[]>) {
  const findActive = vi.fn<SessionAuthDeps['sessions']['findActive']>().mockResolvedValue(null);
  const verifier = createSessionAuth({
    sessions: { findActive, touch: vi.fn() },
    lastTouch: createMemoryCache(),
    idleSeconds: 120,
    logger: { warn: vi.fn() },
    ...(orgs === undefined
      ? {}
      : { rememberWorkspace: { store: () => Promise.resolve(), last: createMemoryCache(), orgs } }),
  });
  return { verifier, findActive };
}

describe('a session that names no workspace (REQ-718)', () => {
  it("REQ-718: finds the session's user without a workspace's idle limit, which find checks later", async () => {
    const { verifier, findActive } = auth(() => Promise.resolve(ORGS));
    const hash = Buffer.alloc(32);
    expect(await verifier.ownerOf?.(hash)).toBeNull();
    const [call] = findActive.mock.calls;
    expect(call?.[0]).toBe(hash);
    expect(call?.[1]).toBeGreaterThan(365 * 24 * 3600);
    expect(call?.[2]).toBeUndefined();
  });

  it('REQ-718: picks the last used workspace and its role, and single mode offers neither', async () => {
    expect(await auth(() => Promise.resolve(ORGS)).verifier.defaultWorkspace?.('usr')).toEqual({
      workspaceId: 'ws_2',
      role: 'approver',
    });
    const single = auth().verifier;
    expect('ownerOf' in single).toBe(false);
    expect('defaultWorkspace' in single).toBe(false);
  });

  it("REQ-359: a multi-mode sign-in answers the landing workspace's role; single mode the served one", async () => {
    const accessOf = vi.fn().mockResolvedValue({ role: 'editor' });
    expect(await signInRole(auth(() => Promise.resolve(ORGS)).verifier, { accessOf }, 'usr')).toBe(
      'approver',
    );
    expect(accessOf).not.toHaveBeenCalled();
    expect(
      await signInRole(auth(() => Promise.resolve([])).verifier, { accessOf }, 'usr'),
    ).toBeNull();
    expect(await signInRole(auth().verifier, { accessOf }, 'usr')).toBe('editor');
  });
});
