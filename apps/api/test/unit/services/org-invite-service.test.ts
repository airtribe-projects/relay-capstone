import { loadEmailTemplates } from '@relay/clients';
import { pino } from 'pino';
import { expect, it, vi } from 'vitest';
import { createOrgInviteService } from '../../../src/services/org-invite-service.js';

const unused = (): Promise<never> => Promise.reject(new Error('not used here'));

it('REQ-752: with plan limits on, an invite whose org has no workspace to read the plan in writes nothing', async () => {
  const transaction = vi.fn(unused);
  const service = createOrgInviteService({
    orgs: {
      orgBySlug: () =>
        Promise.resolve({ orgId: 'org_a', slug: 'a', name: 'A', role: 'admin', personal: false }),
      // An admin demoted and promoted again around this read finds no workspace.
      anchorWorkspace: () => Promise.resolve(null),
    },
    uow: { transaction },
    acceptUow: () => ({ transaction }),
    publicUrl: 'https://relay.example',
    emailTemplates: loadEmailTemplates(new URL('../../../../../', import.meta.url)),
    planLimits: { log: pino({ level: 'silent' }) },
  });
  const res = await service.invite({ id: 'usr_a' }, 'a', {
    email: 'new@example.com',
    org_role: 'member',
    workspaces: [],
  });
  expect(res).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(transaction).not.toHaveBeenCalled();
});
