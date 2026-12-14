import {
  DOMAIN_CHALLENGE_PREFIX,
  DOMAIN_CHALLENGE_VALUE_PREFIX,
  type AccessDomainStatus,
  type AccessPolicy,
  type AccessPolicyWrite,
  type OrgTwoStep,
  type OrgTwoStepWrite,
} from '@relay/contract';
import type {
  AccessPolicyRepository,
  AccessPolicyRow,
  AuditRepository,
  OrgDomainRow,
  OrgRepository,
  OrgSsoRepository,
  UnitOfWork,
} from '@relay/db';
import type { AuditSource } from '../lib/audit-source.js';
import { recordAudit } from './audit.js';
import type { OrgUser } from './org-service.js';
import { fail, ok, type Result } from './result.js';

/** The install-wide sign-in a single-mode policy page shows beside the policy. */
export interface InstallSso {
  readonly provider: 'none' | 'oidc' | 'saml';
  readonly issuer: string | null;
  /** True when local passwords are off, so everyone signs in through the provider. */
  readonly enforced: boolean;
}

export interface AccessPolicyService {
  /** Single mode: the install's policy. */
  install(): Promise<Result<AccessPolicy>>;
  setInstall(write: AccessPolicyWrite, source: AuditSource): Promise<Result<AccessPolicy>>;
  /** Multi mode: one org's, for its owners and admins. */
  org(user: OrgUser, orgSlug: string): Promise<Result<AccessPolicy>>;
  setOrg(user: OrgUser, orgSlug: string, write: AccessPolicyWrite): Promise<Result<AccessPolicy>>;
  /** Multi mode: whether the org asks its members for two-step sign-in, for any member. */
  twoStep(user: OrgUser, orgSlug: string): Promise<Result<OrgTwoStep>>;
  /** Multi mode: the org owner's change to it, audited when it changes (REQ-725, D-3236). */
  setTwoStep(user: OrgUser, orgSlug: string, write: OrgTwoStepWrite): Promise<Result<undefined>>;
}

const NO_ORG = 'Organization not found';
const ADMINS_ONLY = 'Only org owners and admins see and change who may join the organization';
const SINGLE_ONLY = 'This install has organizations; set who may join on each organization';
const MULTI_ONLY = 'This install has no organizations; set who may join under Settings';
const OWNER_ONLY = 'Only the organization owner can change two-step sign-in for members';
const ENV_LOCKED = 'This install sets who may join from its environment (RELAY_ACCESS_MODE)';
const NO_ANYONE =
  "An organization can't let anyone join; list the email domains it has proved, or invite people";

// Nothing opens up on upgrade (D-V3-17): with no row, single mode and every org are invite only.
const INVITE_ONLY: Pick<AccessPolicy, 'mode' | 'domains' | 'default_role' | 'updated_at'> = {
  mode: 'invite_only',
  domains: [],
  default_role: 'viewer',
  updated_at: null,
};

function stored(row: AccessPolicyRow | null) {
  if (row === null) return INVITE_ONLY;
  return {
    mode: row.mode,
    domains: [...row.domains],
    default_role: row.defaultRole,
    updated_at: row.updatedAt.toISOString(),
  };
}

/**
 * True when a write would store what is already in force (D-3256), so saving an unchanged form
 * neither stamps a new time nor pins the invite-only default. Domains compare as a set.
 */
function unchanged(now: ReturnType<typeof stored>, w: AccessPolicyWrite): boolean {
  const domains = new Set(now.domains.map((d) => d.toLowerCase()));
  return (
    now.mode === w.mode &&
    now.default_role === w.default_role &&
    domains.size === w.domains.length &&
    w.domains.every((d) => domains.has(d.toLowerCase()))
  );
}

/** Each listed domain against the org's DNS claims (REQ-736); a domain shows once. */
export function domainStatus(
  domains: readonly string[],
  claims: readonly OrgDomainRow[] | null,
): AccessDomainStatus[] {
  return domains.map((domain) => {
    if (claims === null) return { domain, state: 'not_needed', txt_name: null, txt_value: null };
    const claim = claims.find((c) => c.domain === domain);
    if (claim === undefined) return { domain, state: 'unclaimed', txt_name: null, txt_value: null };
    if (claim.verifiedAt !== null) {
      return { domain, state: 'verified', txt_name: null, txt_value: null };
    }
    return {
      domain,
      state: 'pending',
      txt_name: `${DOMAIN_CHALLENGE_PREFIX}${domain}`,
      txt_value: `${DOMAIN_CHALLENGE_VALUE_PREFIX}${claim.challenge}`,
    };
  });
}

/**
 * Who may join (REQ-729 part one, D-2400): the install's policy in single mode, each org's in
 * multi mode. Stored and shown here; sign-up and sign-in apply it in part two. An env-set policy
 * (RELAY_ACCESS_MODE) pins single mode's and can't be changed from the api.
 */
export function createAccessPolicyService(deps: {
  readonly multi: () => boolean;
  readonly orgs: Pick<OrgRepository, 'orgBySlug'>;
  readonly policies: Pick<
    AccessPolicyRepository,
    'forOrg' | 'setForOrg' | 'install' | 'memberTotp' | 'setMemberTotp'
  >;
  /** The org's provider and domain claims (REQ-736); both owner's-function reads. */
  readonly sso: Pick<OrgSsoRepository, 'sso' | 'domains'>;
  /** Single mode's write and its audit row, in one transaction in the default workspace. */
  readonly installUow: UnitOfWork<{
    readonly policies: Pick<AccessPolicyRepository, 'setInstall' | 'install'>;
    readonly audit: Pick<AuditRepository, 'append'>;
  }>;
  readonly installSso: () => InstallSso;
  /** RELAY_ACCESS_MODE and friends; null when the api may set the policy. */
  readonly envPolicy: AccessPolicyWrite | null;
}): AccessPolicyService {
  function installView(row: AccessPolicyRow | null): AccessPolicy {
    const policy = deps.envPolicy === null ? stored(row) : { ...deps.envPolicy, updated_at: null };
    return {
      ...policy,
      domain_status: domainStatus(policy.domains, null),
      locked_by_env: deps.envPolicy !== null,
      sso: deps.installSso(),
    };
  }

  async function orgFor(user: OrgUser, orgSlug: string): Promise<Result<{ orgId: string }>> {
    if (!deps.multi()) return fail('not_found', MULTI_ONLY);
    const org = await deps.orgs.orgBySlug(user.id, orgSlug);
    if (org === null) return fail('not_found', NO_ORG);
    if (org.role === 'member') return fail('forbidden', ADMINS_ONLY);
    return ok({ orgId: org.orgId });
  }

  async function orgView(user: OrgUser, orgId: string): Promise<Result<AccessPolicy>> {
    const [read, sso, claims] = await Promise.all([
      deps.policies.forOrg(user.id, orgId),
      deps.sso.sso(user.id, orgId),
      deps.sso.domains(user.id, orgId),
    ]);
    // The role went between the org lookup and this read.
    if (read === 'denied') return fail('forbidden', ADMINS_ONLY);
    const policy = stored(read);
    return ok({
      ...policy,
      domain_status: domainStatus(policy.domains, claims),
      locked_by_env: false,
      sso: {
        provider: sso?.protocol ?? 'none',
        issuer: sso === null ? null : (sso.issuer ?? sso.saml?.idpIssuer ?? null),
        enforced: sso?.enforced ?? false,
      },
    });
  }

  const writeRow = (w: AccessPolicyWrite) => ({
    mode: w.mode,
    // Stored as sent in every mode; the console sends none outside allowed domains (D-2121).
    domains: w.domains,
    defaultRole: w.default_role,
  });

  return {
    async install() {
      if (deps.multi()) return fail('not_found', SINGLE_ONLY);
      return ok(installView(deps.envPolicy === null ? await deps.policies.install() : null));
    },

    async setInstall(write, source) {
      if (deps.multi()) return fail('not_found', SINGLE_ONLY);
      if (deps.envPolicy !== null) return fail('forbidden', ENV_LOCKED);
      return deps.installUow.transaction(async ({ policies, audit }) => {
        const now = await policies.install();
        if (unchanged(stored(now), write)) return ok(installView(now));
        await policies.setInstall(
          source.actorType === 'user' ? source.actorId : null,
          writeRow(write),
        );
        await recordAudit(audit, source, {
          area: 'auth',
          action: 'access_policy_changed',
          targetType: 'access_policy',
          targetId: 'install',
          summary: { mode: write.mode, domains: write.domains.length, role: write.default_role },
        });
        return ok(installView(await policies.install()));
      });
    },

    async org(user, orgSlug) {
      const org = await orgFor(user, orgSlug);
      if (!org.ok) return org;
      return orgView(user, org.value.orgId);
    },

    async setOrg(user, orgSlug, write) {
      const org = await orgFor(user, orgSlug);
      if (!org.ok) return org;
      if (write.mode === 'anyone') return fail('invalid_request', NO_ANYONE);
      const now = await deps.policies.forOrg(user.id, org.value.orgId);
      if (now === 'denied') return fail('forbidden', ADMINS_ONLY);
      if (unchanged(stored(now), write)) return orgView(user, org.value.orgId);
      const res = await deps.policies.setForOrg(user.id, org.value.orgId, writeRow(write));
      if (res === 'denied') return fail('forbidden', ADMINS_ONLY);
      if (res === 'invalid') return fail('invalid_request', NO_ANYONE);
      return orgView(user, org.value.orgId);
    },

    async twoStep(user, orgSlug) {
      if (!deps.multi()) return fail('not_found', NO_ORG);
      const org = await deps.orgs.orgBySlug(user.id, orgSlug);
      if (org === null) return fail('not_found', NO_ORG);
      const on = await deps.policies.memberTotp(user.id, org.orgId);
      // They left the org between the two reads.
      if (on === null) return fail('not_found', NO_ORG);
      return ok({ requireMemberTotp: on });
    },

    async setTwoStep(user, orgSlug, write) {
      if (!deps.multi()) return fail('not_found', NO_ORG);
      const org = await deps.orgs.orgBySlug(user.id, orgSlug);
      if (org === null) return fail('not_found', NO_ORG);
      if (org.role !== 'owner') return fail('forbidden', OWNER_ONLY);
      // The function checks ownership again under its locks, so a transfer in between refuses.
      const done = await deps.policies.setMemberTotp(user.id, org.orgId, write.requireMemberTotp);
      return done ? ok(undefined) : fail('forbidden', OWNER_ONLY);
    },
  };
}
