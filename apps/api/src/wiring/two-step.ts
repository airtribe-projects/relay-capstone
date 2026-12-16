import { RUNTIME_SETTINGS, resolveSetting, type WorkspaceRole } from '@relay/contract';
import type { OrgRepository, TotpRepository, UnitOfWork, UserRepository } from '@relay/db';
import { roleAllows } from '../lib/permissions.js';
import { createOrgTwoStepGate, type OrgTwoStepGate } from '../services/org-two-step-service.js';

/**
 * The two-step rules for workspace routes and org routes, wired from the same reads so the two
 * answer alike (REQ-725, D-V3-6, D-3421).
 */
export function wireTwoStep(deps: {
  readonly multi: () => boolean;
  readonly totpUow: UnitOfWork<{ readonly totp: Pick<TotpRepository, 'mustEnrol'> }>;
  readonly loginUow: UnitOfWork<{ readonly users: Pick<UserRepository, 'hasTotp'> }>;
  readonly orgs: Pick<OrgRepository, 'orgBySlug' | 'workspaces'>;
  /** require_totp_for_admins as resolved in that workspace, or the request's own without one. */
  readonly adminsRuleIn: (workspaceId?: string) => Promise<boolean>;
  /** RELAY_REQUIRE_TOTP_FOR_ADMINS, if set. */
  readonly envAdminsRule: number | undefined;
}): {
  readonly requiresTotpEnrolment: (
    userId: string,
    role: WorkspaceRole,
  ) => Promise<boolean | 'shared_org'>;
  readonly twoStep: OrgTwoStepGate;
} {
  // Multi mode: a local account that shares an org sets TOTP up before it acts in a workspace
  // (D-V3-6); the account page, outside this check, is where it does so.
  const mustEnrolSharedOrg = async (userId: string): Promise<boolean> => {
    if (!deps.multi()) return false;
    const { must } = await deps.totpUow.transaction(async ({ totp }) => ({
      ok: true,
      must: await totp.mustEnrol(userId),
    }));
    return must;
  };
  const hasTotp = async (userId: string): Promise<boolean> => {
    const { enrolled } = await deps.loginUow.transaction(async ({ users }) => ({
      ok: true,
      enrolled: await users.hasTotp(userId),
    }));
    return enrolled;
  };
  return {
    async requiresTotpEnrolment(userId, role) {
      if (await mustEnrolSharedOrg(userId)) return 'shared_org' as const;
      if (!roleAllows(role, 'settings:manage') || !(await deps.adminsRuleIn())) return false;
      return !(await hasTotp(userId));
    },
    // An org route has no workspace, so the admins' rule is on when any of the org's own
    // workspaces has it on (each read as that workspace, its org level and env included), and
    // never from ws_default or another org's workspace.
    twoStep: createOrgTwoStepGate({
      orgs: deps.orgs,
      mustEnrolSharedOrg,
      hasTotp,
      async adminsRuleOn(userId, orgId) {
        const spaces = await deps.orgs.workspaces(userId, orgId);
        if (spaces.length === 0) {
          const env = deps.envAdminsRule;
          const rule = RUNTIME_SETTINGS.require_totp_for_admins;
          return resolveSetting(rule, env === undefined ? {} : { env }).value === 1;
        }
        // One short read per workspace, cached by the settings service, in turn.
        for (const space of spaces) {
          if (await deps.adminsRuleIn(space.id)) return true;
        }
        return false;
      },
    }),
  };
}
