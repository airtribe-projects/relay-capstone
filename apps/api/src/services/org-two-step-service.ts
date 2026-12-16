import type { OrgRepository, OrgRoleColumn } from '@relay/db';
import { ACCOUNT_TOTP_MESSAGE, TOTP_ENROLMENT_MESSAGE } from '../lib/session-token.js';
import type { OrgUser } from './org-service.js';
import { fail, ok, type Result } from './result.js';

/**
 * Refuses an org route to a session that must set up two-step first, with the workspace routes'
 * answer (REQ-725, D-3421). `ok` lets the route itself decide, including a non-member's 404.
 */
export type OrgTwoStepGate = (user: OrgUser, orgSlug: string) => Promise<Result<null>>;

// The org's owner and admins keep the admins' rule; a plain member only the shared-org one.
const UNDER_ADMINS_RULE: Readonly<Record<OrgRoleColumn, boolean>> = {
  owner: true,
  admin: true,
  member: false,
};

export function createOrgTwoStepGate(deps: {
  readonly orgs: Pick<OrgRepository, 'orgBySlug'>;
  /** The shared-org rule: a local account without TOTP that shares an org (D-V3-6). */
  readonly mustEnrolSharedOrg: (userId: string) => Promise<boolean>;
  /** Whether require_totp_for_admins is on for this org, never another org's workspace. */
  readonly adminsRuleOn: (userId: string, orgId: string) => Promise<boolean>;
  readonly hasTotp: (userId: string) => Promise<boolean>;
}): OrgTwoStepGate {
  return async (user, orgSlug) => {
    const org = await deps.orgs.orgBySlug(user.id, orgSlug);
    if (org === null) return ok(null);
    if (await deps.mustEnrolSharedOrg(user.id)) {
      return fail('totp_enrolment_required', ACCOUNT_TOTP_MESSAGE);
    }
    if (
      !UNDER_ADMINS_RULE[org.role] ||
      !(await deps.adminsRuleOn(user.id, org.orgId)) ||
      (await deps.hasTotp(user.id))
    ) {
      return ok(null);
    }
    return fail('forbidden', TOTP_ENROLMENT_MESSAGE);
  };
}
