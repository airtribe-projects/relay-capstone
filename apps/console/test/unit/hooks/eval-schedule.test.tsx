// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { queryKeys } from '../../../src/hooks/query-keys.js';
import { useEvalSchedule } from '../../../src/hooks/use-evals.js';
import { apiError, json } from '../../support/fake-api.js';
import { hookHarness } from '../../support/hook-harness.js';

afterEach(() => {
  window.sessionStorage.clear();
});

describe('eval schedule fires (REQ-500)', () => {
  it('REQ-500: a schedule made and fired elsewhere after a read of none reloads the run list', async () => {
    let made = false;
    const h = hookHarness({
      'GET /ai/eval-suites/triage/schedule': () =>
        made
          ? json(200, {
              suite: 'triage',
              cron: '0 * * * *',
              timezone: 'UTC',
              paused: false,
              next_fire_at: null,
              last_fired_at: '2026-12-14T01:00:00.000Z',
              last_run_id: 'evr_new',
              created_by: null,
              updated_at: '2026-12-14T01:00:00.000Z',
            })
          : apiError(404, 'not_found', 'no schedule'),
    });
    const invalidate = vi.spyOn(h.queryClient, 'invalidateQueries');
    const { result } = renderHook(() => useEvalSchedule('triage'), { wrapper: h.wrapper });
    await waitFor(() => {
      expect(result.current.data).toBeNull();
    });
    made = true;
    await act(() => result.current.refetch());
    await waitFor(() => {
      expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.evalRuns('triage') });
    });
  });
});
