import type {
  AccessPolicy,
  AccessPolicyWrite,
  ErrorBody,
  OrgTwoStep,
  OrgTwoStepWrite,
} from '@relay/contract';
import type { AuditSource } from '../lib/audit-source.js';
import type { AccessPolicyService } from '../services/access-policy-service.js';
import type { LoginService } from '../services/login-service.js';
import type { OrgTwoStepGate } from '../services/org-two-step-service.js';
import type { Result } from '../services/result.js';
import { SUCCESS_STATUS, toErrorResult, type HttpResult } from './http-result.js';

const PRIVATE = { 'cache-control': 'private, no-store' };

type Res = Promise<HttpResult<AccessPolicy | ErrorBody>>;

export interface AccessPolicyController {
  install(): Res;
  setInstall(body: AccessPolicyWrite, source: AuditSource): Res;
  org(token: string | null, orgSlug: string): Res;
  setOrg(token: string | null, orgSlug: string, body: AccessPolicyWrite): Res;
  twoStep(token: string | null, orgSlug: string): Promise<HttpResult<OrgTwoStep | ErrorBody>>;
  setTwoStep(
    token: string | null,
    orgSlug: string,
    body: OrgTwoStepWrite,
  ): Promise<HttpResult<ErrorBody | null>>;
}

/** Who may join (REQ-729): the install's on the platform routes, an org's on the session's. */
export function createAccessPolicyController(deps: {
  readonly sessions: Pick<LoginService, 'current'>;
  readonly policies: AccessPolicyService;
  /** Absent outside production, where no session must set up two-step first. */
  readonly twoStep?: OrgTwoStepGate;
}): AccessPolicyController {
  const answer = (status: number, res: Result<AccessPolicy>) =>
    res.ok ? { status, body: res.value, headers: PRIVATE } : toErrorResult(res.error);
  async function signedIn(token: string | null) {
    if (token === null) return null;
    const found = await deps.sessions.current(token);
    return found.ok ? { id: found.value.user.id } : null;
  }
  const signIn = () => toErrorResult({ code: 'unauthorized', message: 'Sign in' });
  /** Signed in, and past the two-step rule the workspace routes apply (REQ-725, D-3421). */
  async function inOrg(
    token: string | null,
    orgSlug: string,
  ): Promise<{ ok: true; user: { id: string } } | { ok: false; result: HttpResult<ErrorBody> }> {
    const user = await signedIn(token);
    if (user === null) return { ok: false, result: signIn() };
    const gate = await deps.twoStep?.(user, orgSlug);
    if (gate !== undefined && !gate.ok) return { ok: false, result: toErrorResult(gate.error) };
    return { ok: true, user };
  }
  return {
    install: async () => answer(SUCCESS_STATUS.getAccessPolicy, await deps.policies.install()),
    setInstall: async (body, source) =>
      answer(SUCCESS_STATUS.putAccessPolicy, await deps.policies.setInstall(body, source)),
    async org(token, orgSlug) {
      const who = await inOrg(token, orgSlug);
      if (!who.ok) return who.result;
      const { user } = who;
      return answer(SUCCESS_STATUS.getOrgAccessPolicy, await deps.policies.org(user, orgSlug));
    },
    async setOrg(token, orgSlug, body) {
      const who = await inOrg(token, orgSlug);
      if (!who.ok) return who.result;
      const { user } = who;
      return answer(
        SUCCESS_STATUS.putOrgAccessPolicy,
        await deps.policies.setOrg(user, orgSlug, body),
      );
    },
    async twoStep(token, orgSlug) {
      const who = await inOrg(token, orgSlug);
      if (!who.ok) return who.result;
      const { user } = who;
      const res = await deps.policies.twoStep(user, orgSlug);
      return res.ok
        ? { status: SUCCESS_STATUS.getOrgTwoStep, body: res.value, headers: PRIVATE }
        : toErrorResult(res.error);
    },
    async setTwoStep(token, orgSlug, body) {
      const who = await inOrg(token, orgSlug);
      if (!who.ok) return who.result;
      const { user } = who;
      const res = await deps.policies.setTwoStep(user, orgSlug, body);
      return res.ok
        ? { status: SUCCESS_STATUS.putOrgTwoStep, body: null, headers: PRIVATE }
        : toErrorResult(res.error);
    },
  };
}
