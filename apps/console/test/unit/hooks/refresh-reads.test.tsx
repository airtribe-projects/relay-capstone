// @vitest-environment jsdom
import type { WebhookDelivery, WorkspaceMember } from '@relay/contract';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useMemberChange } from '../../../src/hooks/use-members.js';
import { useRunVersion } from '../../../src/hooks/use-runs.js';
import { useTemplates } from '../../../src/hooks/use-templates.js';
import { useWebhookDeliveries } from '../../../src/hooks/use-webhooks.js';
import { useSaveWorkspaceTemplate } from '../../../src/hooks/use-workspace-templates.js';
import { apiError, json } from '../../support/fake-api.js';
import { hookHarness } from '../../support/hook-harness.js';
import { TEST_SESSION } from '../../support/render.js';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.sessionStorage.clear();
});

const reads = (calls: { method: string; path: string }[], path: string): number =>
  calls.filter((c) => c.method === 'GET' && c.path === path).length;

describe('reads that a change or a new visit outdates', () => {
  it('REQ-374: each visit to a run page reads the serving version again', async () => {
    const h = hookHarness({
      'GET /runs/run_1/version': () =>
        json(200, {
          run_id: 'run_1',
          workflow_id: 'wf_1',
          workflow_version: 1,
          current_version: 1,
        }),
    });
    const first = renderHook(() => useRunVersion('run_1'), { wrapper: h.wrapper });
    await waitFor(() => {
      expect(first.result.current.isSuccess).toBe(true);
    });
    first.unmount();
    renderHook(() => useRunVersion('run_1'), { wrapper: h.wrapper });
    await waitFor(() => {
      expect(reads(h.calls, '/runs/run_1/version')).toBe(2);
    });
  });

  it('REQ-345: saving a template reads the gallery again', async () => {
    const h = hookHarness({
      'GET /templates': () => json(200, { templates: [] }),
      'POST /workspace-templates': () => json(201, { id: 'tpl_1', name: 'Mine' }),
    });
    const { result } = renderHook(
      () => ({ gallery: useTemplates(), save: useSaveWorkspaceTemplate() }),
      { wrapper: h.wrapper },
    );
    await waitFor(() => {
      expect(result.current.gallery.isSuccess).toBe(true);
    });
    await act(() =>
      result.current.save.mutateAsync({
        workflow_id: 'wf_1',
        template_id: 'mine',
        preview_sha256: 'a'.repeat(64),
      }),
    );
    await waitFor(() => {
      expect(reads(h.calls, '/templates')).toBe(2);
    });
  });

  it('REQ-435: changing one’s own role reads the session again, so the shell follows it', async () => {
    const me: WorkspaceMember = {
      user_id: TEST_SESSION.user.id,
      email: TEST_SESSION.user.email,
      role: 'admin',
    };
    const h = hookHarness({
      [`PATCH /workspace/members/${me.user_id}`]: () => new Response(null, { status: 204 }),
      'GET /auth/methods': () => json(200, { local: true, oidc: false }),
      'GET /auth/session': () => json(200, { ...TEST_SESSION, workspace_role: 'viewer' }),
    });
    const done = vi.fn();
    const { result } = renderHook(() => useMemberChange(done), { wrapper: h.wrapper });
    await act(() => result.current.mutateAsync({ member: me, role: 'viewer' }));
    const now = h.sessions.get();
    expect(now.status === 'signed_in' && now.session.workspace_role).toBe('viewer');
    expect(done).toHaveBeenCalledOnce();
  });

  it('REQ-435: removing oneself leaves the workspace and reads the session where the api serves it', async () => {
    const me: WorkspaceMember = {
      user_id: TEST_SESSION.user.id,
      email: TEST_SESSION.user.email,
      role: 'admin',
    };
    const h = hookHarness({
      [`DELETE /workspace/members/${me.user_id}`]: () => new Response(null, { status: 204 }),
      'GET /auth/methods': () => json(200, { local: true, oidc: false }),
      // Multi mode: the workspace left answers 404; with no header the api picks another one.
      'GET /auth/session': (call) =>
        call.headers.get('x-relay-workspace') === 'ws_1'
          ? apiError(404, 'not_found', 'not found')
          : json(200, { ...TEST_SESSION, workspace_role: 'viewer' }),
    });
    const { result } = renderHook(() => useMemberChange(vi.fn()), { wrapper: h.wrapper });
    await act(() => result.current.mutateAsync({ member: me, role: null }));
    const now = h.sessions.get();
    expect(now.status === 'signed_in' && now.session.workspace_role).toBe('viewer');
  });

  it('REQ-435: removing oneself with no workspace left goes back to sign-in', async () => {
    const me: WorkspaceMember = {
      user_id: TEST_SESSION.user.id,
      email: TEST_SESSION.user.email,
      role: 'owner',
    };
    const h = hookHarness({
      [`DELETE /workspace/members/${me.user_id}`]: () => new Response(null, { status: 204 }),
      'GET /auth/methods': () => json(200, { local: true, oidc: false }),
      'GET /auth/session': () =>
        apiError(403, 'forbidden', 'You are not a member of this workspace'),
    });
    const { result } = renderHook(() => useMemberChange(vi.fn()), { wrapper: h.wrapper });
    await act(() => result.current.mutateAsync({ member: me, role: null }));
    expect(h.sessions.get()).toEqual({
      status: 'signed_out',
      methods: { local: true, oidc: false },
      ended: true,
    });
  });

  const delivery = (nextAttemptAt: string | null): WebhookDelivery => ({
    id: 'msg_1',
    event_type: 'webhook.test',
    event_id: '1',
    state: 'pending',
    attempts: nextAttemptAt === null ? 0 : 1,
    next_attempt_at: nextAttemptAt,
    last_attempt_at: null,
    last_status: null,
    last_error: null,
    delivered_at: null,
    created_at: '2026-12-17T09:00:00.000Z',
  });
  const deliveryReads = async (pending: () => WebhookDelivery): Promise<number> => {
    const path = '/webhooks/wh_1/deliveries?limit=100';
    const h = hookHarness({ [`GET ${path}`]: () => json(200, { deliveries: [pending()] }) });
    const { result } = renderHook(() => useWebhookDeliveries('wh_1', ''), {
      wrapper: h.wrapper,
    });
    await waitFor(() => {
      expect(result.current.isSuccess).toBe(true);
    });
    await act(() => vi.advanceTimersByTimeAsync(6_000));
    return reads(h.calls, path);
  };

  it('REQ-237: an open delivery list reads again while a delivery is pending', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    expect(await deliveryReads(() => delivery(new Date().toISOString()))).toBeGreaterThan(1);
  });

  it('REQ-237: a delivery its disabled endpoint holds, or one in a long backoff, is not polled', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    expect(await deliveryReads(() => delivery(null))).toBe(1);
    cleanup();
    const inAnHour = new Date(Date.now() + 3_600_000).toISOString();
    expect(await deliveryReads(() => delivery(inAnHour))).toBe(1);
  });
});
