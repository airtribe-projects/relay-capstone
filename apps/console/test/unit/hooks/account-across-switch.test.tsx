// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useAccountChange, useDeleteAccount } from '../../../src/hooks/use-account.js';
import { heldResponse, hookHarness } from '../../support/hook-harness.js';
import { json } from '../../support/fake-api.js';
import { TEST_SESSION } from '../../support/render.js';

afterEach(() => {
  window.sessionStorage.clear();
});

/** The account call is answered by hand, after the tab has moved to ws_2. */
function harness() {
  const held = heldResponse();
  const h = hookHarness({
    'PATCH /account': () => held.promise,
    'DELETE /account': () => held.promise,
    'GET /account': () => json(200, {}),
  });
  const moveThenAnswer = (): void => {
    h.move('ws_2');
    held.answer(new Response(null, { status: 204 }));
  };
  return { ...h, moveThenAnswer };
}

describe('account changes across a workspace switch (REQ-726)', () => {
  it('REQ-726: a rename that answers after a switch still renames the user menu', async () => {
    const h = harness();
    const { result } = renderHook(() => useAccountChange(), { wrapper: h.wrapper });
    act(() => {
      result.current.mutate({ kind: 'rename', displayName: 'Ops Lead' });
    });
    act(h.moveThenAnswer);
    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });
    const now = h.sessions.get();
    expect(now.status === 'signed_in' && now.session.user.display_name).toBe('Ops Lead');
  });

  it('REQ-726: deleting the account signs out even when the tab switched workspace meanwhile', async () => {
    const h = harness();
    const { result } = renderHook(() => useDeleteAccount(), { wrapper: h.wrapper });
    act(() => {
      result.current.mutate({ confirm_email: TEST_SESSION.user.email });
    });
    act(h.moveThenAnswer);
    await waitFor(() => {
      expect(h.sessions.get().status).toBe('signed_out');
    });
  });
});
