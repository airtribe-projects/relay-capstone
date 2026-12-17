import { describe, expect, it, vi } from 'vitest';
import type { AccessPolicyWrite } from '@relay/contract';
import type { AccessPolicyRow, AccessPolicyWriteRow } from '@relay/db';
import type { AuditSource } from '../../../src/lib/audit-source.js';
import { createAccessPolicyService } from '../../../src/services/access-policy-service.js';

const source: AuditSource = {
  actorType: 'user',
  actorId: 'admin',
  channel: 'console',
  requestId: 'request',
  traceId: null,
};

function fixture() {
  let row: AccessPolicyRow | null = null;
  const append = vi.fn(() => Promise.resolve());
  const setInstall = vi.fn((_userId: string | null, w: AccessPolicyWriteRow) => {
    row = { ...w, updatedAt: new Date('2026-12-13T10:00:00Z') };
    return Promise.resolve();
  });
  const install = () => Promise.resolve(row);
  const service = createAccessPolicyService({
    multi: () => false,
    orgs: { orgBySlug: () => Promise.resolve(null) },
    policies: {
      forOrg: () => Promise.resolve(null),
      setForOrg: () => Promise.resolve('denied'),
      install,
      memberTotp: () => Promise.reject(new Error('not used here')),
      setMemberTotp: () => Promise.reject(new Error('not used here')),
    },
    sso: { sso: () => Promise.resolve(null), domains: () => Promise.resolve([]) },
    installUow: {
      transaction: (fn) => fn({ policies: { setInstall, install }, audit: { append } }),
    },
    installSso: () => ({ provider: 'none', issuer: null, enforced: false }),
    envPolicy: null,
  });
  return { service, setInstall, append };
}

const write = (w: Partial<AccessPolicyWrite> = {}): AccessPolicyWrite => ({
  mode: 'invite_only',
  domains: [],
  default_role: 'viewer',
  ...w,
});

describe('install access policy writes (REQ-729)', () => {
  it('REQ-729: saving the policy unchanged writes and audits nothing, and pins no default (D-3256)', async () => {
    const f = fixture();
    await expect(f.service.setInstall(write(), source)).resolves.toMatchObject({
      ok: true,
      value: { mode: 'invite_only', updated_at: null },
    });
    expect(f.setInstall).not.toHaveBeenCalled();
    const changed = write({
      mode: 'allowed_domains',
      domains: ['acme.io'],
      default_role: 'editor',
    });
    await expect(f.service.setInstall(changed, source)).resolves.toMatchObject({ ok: true });
    expect(f.setInstall).toHaveBeenCalledTimes(1);
    expect(f.append).toHaveBeenCalledTimes(1);
    await expect(f.service.setInstall(changed, source)).resolves.toMatchObject({
      ok: true,
      value: { mode: 'allowed_domains', domains: ['acme.io'], default_role: 'editor' },
    });
    expect(f.setInstall).toHaveBeenCalledTimes(1);
    expect(f.append).toHaveBeenCalledTimes(1);
  });
});

describe('org access policy writes (REQ-729)', () => {
  function orgFixture(stored: AccessPolicyRow | null) {
    const setForOrg = vi.fn(() => Promise.resolve('done' as const));
    const service = createAccessPolicyService({
      multi: () => true,
      orgs: {
        orgBySlug: () =>
          Promise.resolve({
            orgId: 'org_1',
            slug: 'acme',
            name: 'Acme',
            role: 'owner',
            personal: false,
          }),
      },
      policies: {
        forOrg: () => Promise.resolve(stored),
        setForOrg,
        install: () => Promise.resolve(null),
        memberTotp: () => Promise.reject(new Error('not used here')),
        setMemberTotp: () => Promise.reject(new Error('not used here')),
      },
      sso: { sso: () => Promise.resolve(null), domains: () => Promise.resolve([]) },
      installUow: { transaction: () => Promise.reject(new Error('single mode only')) },
      installSso: () => ({ provider: 'none', issuer: null, enforced: false }),
      envPolicy: null,
    });
    return { service, setForOrg };
  }
  const owner = { id: 'owner' };

  it("REQ-729: an org's policy sent back unchanged is not written, domains compared as a set (D-3256)", async () => {
    const f = orgFixture({
      mode: 'allowed_domains',
      domains: ['acme.io', 'acme.dev'],
      defaultRole: 'editor',
      updatedAt: new Date('2026-12-13T10:00:00Z'),
    });
    const same = write({
      mode: 'allowed_domains',
      domains: ['acme.dev', 'acme.io'],
      default_role: 'editor',
    });
    await expect(f.service.setOrg(owner, 'acme', same)).resolves.toMatchObject({ ok: true });
    expect(f.setForOrg).not.toHaveBeenCalled();
    await f.service.setOrg(owner, 'acme', { ...same, domains: ['acme.io'] });
    expect(f.setForOrg).toHaveBeenCalledTimes(1);
  });

  it("REQ-729: the 'anyone' refusal still comes before the unchanged check (D-3256)", async () => {
    const f = orgFixture(null);
    await expect(f.service.setOrg(owner, 'acme', write({ mode: 'anyone' }))).resolves.toMatchObject(
      { ok: false, error: { code: 'invalid_request' } },
    );
    expect(f.setForOrg).not.toHaveBeenCalled();
  });
});
