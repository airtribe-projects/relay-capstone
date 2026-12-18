// @vitest-environment jsdom
import type { AccessPolicyWrite } from '@relay/contract';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '../../../src/hooks/query-keys.js';
import { useOrganization, useOrgSettings } from '../../../src/hooks/use-organization.js';
import { useAccessPolicy } from '../../../src/hooks/use-org-settings.js';
import { apiError, json } from '../../support/fake-api.js';
import { heldResponse, hookHarness } from '../../support/hook-harness.js';

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

const ORG = (name: string) => ({ id: 'org_1', slug: 'acme', name });

describe('organization writes (REQ-449)', () => {
  it('REQ-449: a rename is not undone by an older read and refreshes the switcher', async () => {
    const reads = [heldResponse(), heldResponse()];
    const h = hookHarness({
      'GET /organization': () => reads.shift()?.promise ?? json(200, ORG('Old')),
      'PATCH /organization': () => json(200, ORG('New')),
    });
    const invalidate = vi.spyOn(h.queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useOrganization(), { wrapper: h.wrapper });
    const [first, late] = [...reads];
    first?.answer(json(200, ORG('Old')));
    await waitFor(() => {
      expect(result.current.organization.data).toEqual(ORG('Old'));
    });
    void result.current.organization.refetch();
    await act(() => result.current.rename.mutateAsync('New'));
    late?.answer(json(200, ORG('Old')));
    await new Promise((r) => setTimeout(r, 20));
    expect(h.queryClient.getQueryData(queryKeys.organization())).toEqual(ORG('New'));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.myOrgs() });
  });

  it('REQ-449: a version race whose reread fails reports the failure, not stale values', async () => {
    let reads = 0;
    const h = hookHarness({
      'GET /settings/runtime': () => (++reads === 1 ? json(200, []) : apiError(500, 'x', 'down')),
      'PUT /settings/org/hook_ip': () => apiError(409, 'version_conflict', 'stale'),
    });
    const { result } = renderHook(() => useOrgSettings(), { wrapper: h.wrapper });
    await waitFor(() => {
      expect(result.current.settings.data).toEqual([]);
    });
    await expect(
      result.current.save.mutateAsync({ key: 'hook_ip', write: { version: 0, value: 5 } }),
    ).rejects.toMatchObject({ status: 500 });
  });
});

describe('access policy save (REQ-729)', () => {
  it('REQ-729: a read that answers after the save never puts the old policy back', async () => {
    const OLD: AccessPolicyWrite = { mode: 'invite_only', domains: [], default_role: 'viewer' };
    const NEW: AccessPolicyWrite = { mode: 'anyone', domains: [], default_role: 'editor' };
    const reads = [heldResponse(), heldResponse()];
    const h = hookHarness({
      'GET /settings/access': () => reads.shift()?.promise ?? json(200, OLD),
      'PUT /settings/access': () => json(200, NEW),
    });
    const { result } = renderHook(() => useAccessPolicy(), { wrapper: h.wrapper });
    const [first, late] = [...reads];
    first?.answer(json(200, OLD));
    await waitFor(() => {
      expect(result.current.policy.data).toEqual(OLD);
    });
    void result.current.policy.refetch();
    await act(() => result.current.save.mutateAsync(NEW));
    late?.answer(json(200, OLD));
    await new Promise((r) => setTimeout(r, 20));
    expect(h.queryClient.getQueryData(queryKeys.accessPolicy())).toEqual(NEW);
  });
});
