// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { useTwoStepSetup } from '../../../src/routes/two-step-flow.js';
import { heldResponse, hookHarness } from '../../support/hook-harness.js';
import { json } from '../../support/fake-api.js';

afterEach(() => {
  window.sessionStorage.clear();
});

const enrolment = (secret: string) => ({
  secret,
  otpauth_uri: `otpauth://totp/Relay:ops%40example.com?secret=${secret}`,
  expires_at: new Date(Date.now() + 600_000).toISOString(),
});

describe('one two-step set-up (REQ-725)', () => {
  it('REQ-725: a new key is refused while a code for the shown key is being checked', async () => {
    const held = heldResponse();
    let keys = ['AAAAAAAAAAAAAAAA', 'BBBBBBBBBBBBBBBB'];
    const h = hookHarness({
      'POST /account/totp': () => {
        const [next, ...rest] = keys;
        keys = rest;
        return json(201, enrolment(next ?? 'CCCCCCCCCCCCCCCC'));
      },
      'POST /account/totp/confirm': () => held.promise,
      'GET /account': () => json(200, {}),
    });
    const { result } = renderHook(() => useTwoStepSetup(), { wrapper: h.wrapper });
    await act(async () => {
      await result.current.start('my-password-1');
    });
    act(() => {
      result.current.setCode('123456');
    });
    act(() => {
      result.current.finish();
    });
    await waitFor(() => {
      expect(result.current.confirm.isPending).toBe(true);
    });
    let started = true;
    await act(async () => {
      started = await result.current.start('my-password-1');
    });
    expect(started).toBe(false);
    expect(h.calls.filter((c) => c.path === '/account/totp')).toHaveLength(1);
    expect(result.current.enrolment?.secret).toBe('AAAAAAAAAAAAAAAA');
    act(() => {
      held.answer(new Response(null, { status: 204 }));
    });
    await waitFor(() => {
      expect(result.current.confirm.isSuccess).toBe(true);
    });
  });
});
