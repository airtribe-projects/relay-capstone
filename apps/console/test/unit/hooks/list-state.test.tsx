// @vitest-environment jsdom
import type { Approval, ApprovalPage } from '@relay/contract';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useApprovalInbox } from '../../../src/hooks/use-approval-inbox.js';
import { useSavedViews } from '../../../src/hooks/use-saved-views.js';
import { json } from '../../support/fake-api.js';
import { hookHarness } from '../../support/hook-harness.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

const approval = (id: string, createdAt = '2026-11-30T11:00:00.000Z'): Approval => ({
  id,
  run_id: `run_${id}`,
  workflow_id: 'wf_expense_approval',
  node_id: 'finance_gate',
  step_seq: 2,
  message: 'Expense needs approval',
  status: 'pending',
  decided_by: null,
  decided_at: null,
  created_at: createdAt,
});

describe('list state a reread or a remount must keep right', () => {
  it('REQ-247: an approval decided elsewhere after Load more leaves the pending list', async () => {
    const [a1, a2, a3] = [approval('apr_1'), approval('apr_2'), approval('apr_3')];
    let first = [a1, a2];
    const h = hookHarness({
      'GET /approvals?status=pending&limit=50': () =>
        json(200, { approvals: first, next_cursor: 'c1' }),
      'GET /approvals?status=pending&limit=50&cursor=c1': () =>
        json(200, { approvals: [a3], next_cursor: null }),
    });
    const { result } = renderHook(() => useApprovalInbox('pending'), { wrapper: h.wrapper });
    await waitFor(() => {
      expect(result.current.approvals).toHaveLength(2);
    });
    act(() => {
      result.current.loadMore();
    });
    await waitFor(() => {
      expect(result.current.approvals).toHaveLength(3);
    });
    first = [a2];
    await act(() => h.queryClient.refetchQueries());
    await waitFor(() => {
      expect(result.current.approvals.map((a) => a.id)).toEqual(['apr_2', 'apr_3']);
    });
  });

  it('REQ-247: a decided approval at the bottom of the frozen page leaves the pending list', async () => {
    const at = (n: string): Approval => approval(`apr_${n}`, `2026-11-30T11:0${n}:00.000Z`);
    const [a1, a2, a3, a4] = [at('1'), at('2'), at('3'), at('4')];
    let first: ApprovalPage = { approvals: [a1, a2, a3], next_cursor: 'c1' };
    const h = hookHarness({
      'GET /approvals?status=pending&limit=50': () => json(200, first),
      'GET /approvals?status=pending&limit=50&cursor=c1': () =>
        json(200, { approvals: [a4], next_cursor: null }),
    });
    const { result } = renderHook(() => useApprovalInbox('pending'), { wrapper: h.wrapper });
    await waitFor(() => {
      expect(result.current.approvals).toHaveLength(3);
    });
    act(() => {
      result.current.loadMore();
    });
    await waitFor(() => {
      expect(result.current.approvals).toHaveLength(4);
    });
    // The last frozen row is decided: the first page now reaches into the older range.
    first = { approvals: [a1, a2, a4], next_cursor: 'c2' };
    await act(() => h.queryClient.refetchQueries());
    await waitFor(() => {
      expect(result.current.approvals.map((a) => a.id)).toEqual(['apr_1', 'apr_2', 'apr_4']);
    });
    // Every frozen row decided at once.
    first = { approvals: [a4], next_cursor: null };
    await act(() => h.queryClient.refetchQueries());
    await waitFor(() => {
      expect(result.current.approvals.map((a) => a.id)).toEqual(['apr_4']);
    });
  });

  it('REQ-246: with storage refused, a saved view outlives a filter change', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    const before = renderHook(() => useSavedViews('relay.views.test'));
    act(() => {
      before.result.current.save({ name: 'Failed', query: '?status=failed' });
    });
    before.unmount();
    const after = renderHook(() => useSavedViews('relay.views.test'));
    expect(after.result.current.views).toEqual([{ name: 'Failed', query: '?status=failed' }]);
  });
});
