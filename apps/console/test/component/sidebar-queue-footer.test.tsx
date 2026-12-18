// @vitest-environment jsdom
import '../support/dom.js';
import { act, screen, waitFor } from '@testing-library/react';
import type { SessionView, SystemHealth, WorkspaceRole } from '@relay/contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QUEUE_SAMPLE_MS } from '../../src/hooks/use-sidebar-health.js';
import { apiError, json, type Recorded, type Responder } from '../support/fake-api.js';
import { renderSignedIn, TEST_SESSION } from '../support/render.js';

function report(due: number, live = 3, expired = 0, workers: 'ok' | 'warn' = 'ok'): SystemHealth {
  return {
    status: 'ok',
    checked_at: '2026-12-13T08:00:00.000Z',
    checks: [
      {
        name: 'leases',
        status: 'ok',
        summary: 'leases',
        details: { leased: 2, expired, oldest_expired_seconds: null, reclaimed: 0 },
      },
      { name: 'queue', status: 'ok', summary: 'queue', details: { due, live_workers: live } },
      { name: 'workers', status: workers, summary: 'workers', details: { live } },
    ],
  };
}

const footer = () => document.querySelector<HTMLElement>('[data-queue-footer]');
const healthReads = (calls: Recorded[]) => calls.filter((c) => c.path === '/ops/health');

function asRole(role: WorkspaceRole): Record<string, Responder> {
  const session: SessionView = { ...TEST_SESSION, workspace_role: role };
  return {
    'GET /auth/session': () => json(200, session, { 'x-relay-event-session': 'a'.repeat(64) }),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('sidebar queue footer', () => {
  it('REQ-241, REQ-375: an admin sees the queue depth, the live workers and the stale leases', async () => {
    const { calls } = renderSignedIn({
      hash: '#/runs',
      routes: { 'GET /ops/health': () => json(200, report(4, 3, 1)) },
    });
    await waitFor(() => {
      expect(footer()).not.toBeNull();
    });
    const box = footer();
    if (box === null) throw new Error('no footer');
    expect(box).toHaveTextContent('Queue · last 5 min');
    expect(screen.getByRole('region', { name: 'Queue and workers' })).toBe(box);
    expect(box.querySelector('[data-queue-depth]')).toHaveTextContent('4');
    expect(box).toHaveTextContent('Queue depth 4');
    expect(box.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(box.querySelector('[data-workers]')).toHaveTextContent('3 workers');
    expect(box.querySelector('[data-workers]')).toHaveClass('bg-success-subtle');
    expect(box.querySelector('[data-stale-leases]')).toHaveTextContent('1 stale lease');
    expect(healthReads(calls)).toHaveLength(1);
  });

  it('REQ-241, REQ-375: workers in warning take the warning tone', async () => {
    renderSignedIn({
      hash: '#/runs',
      routes: { 'GET /ops/health': () => json(200, report(0, 1, 2, 'warn')) },
    });
    await waitFor(() => {
      expect(footer()?.querySelector('[data-workers]')).toHaveClass('bg-warning-subtle');
    });
    expect(footer()).toHaveTextContent('1 worker');
    expect(footer()).toHaveTextContent('2 stale leases');
  });

  it.each(['viewer', 'approver', 'editor'] as const)(
    'REQ-241, REQ-375: a %s gets no footer and no health read',
    async (role) => {
      const { calls } = renderSignedIn({ hash: '#/runs', routes: asRole(role) });
      await screen.findByRole('heading', { level: 1, name: 'Runs' });
      await screen.findByText('prod');
      expect(footer()).toBeNull();
      expect(healthReads(calls)).toHaveLength(0);
    },
  );

  it('REQ-241, REQ-375: the core profile gets no footer and no health read', async () => {
    const { calls } = renderSignedIn({
      hash: '#/runs',
      routes: { 'GET /ops/flags': () => json(200, { profile: 'graded', flags: [] }) },
    });
    await screen.findByRole('heading', { level: 1, name: 'Runs' });
    await screen.findByText('graded');
    expect(footer()).toBeNull();
    expect(healthReads(calls)).toHaveLength(0);
  });

  it('REQ-241, REQ-375: a refused read hides the footer quietly and is never asked again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { calls } = renderSignedIn({
      hash: '#/runs',
      routes: { 'GET /ops/health': () => apiError(403, 'forbidden', 'Not allowed') },
    });
    await waitFor(() => {
      expect(healthReads(calls)).toHaveLength(1);
    });
    await screen.findByRole('heading', { level: 1, name: 'Runs' });
    expect(footer()).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    // Single mode's member may not be an admin: a 403 stops the sampling, not just this one.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(QUEUE_SAMPLE_MS * 3);
    });
    expect(healthReads(calls)).toHaveLength(1);
  });

  it('REQ-241, REQ-433: the System health landing shows the whole report, so the footer steps aside there (D-3220)', async () => {
    const { calls } = renderSignedIn({
      hash: '#/settings/admin',
      routes: { 'GET /ops/health': () => json(200, report(4)) },
    });
    await screen.findByRole('region', { name: 'Health' });
    expect(footer()).toBeNull();
    expect(healthReads(calls)).toHaveLength(1);
  });

  it('REQ-241, REQ-375: it samples every 30 s, and pausing live updates stops the sampling', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let due = 2;
    const { calls } = renderSignedIn({
      hash: '#/runs',
      routes: { 'GET /ops/health': () => json(200, report(due++)) },
    });
    await waitFor(() => {
      expect(footer()?.querySelector('[data-queue-depth]')).toHaveTextContent('2');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(QUEUE_SAMPLE_MS);
    });
    await waitFor(() => {
      expect(footer()?.querySelector('[data-queue-depth]')).toHaveTextContent('3');
    });
    expect(healthReads(calls)).toHaveLength(2);
    // Pause live updates from the header, then a whole minute passes without a read.
    act(() => {
      screen.getByRole('button', { name: 'Live updates', pressed: true }).click();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(QUEUE_SAMPLE_MS * 2);
    });
    expect(healthReads(calls)).toHaveLength(2);
  });

  it('REQ-241, REQ-375: after a long pause the graph drops samples older than its five minutes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let due = 2;
    renderSignedIn({
      hash: '#/runs',
      routes: { 'GET /ops/health': () => json(200, report(due++)) },
    });
    const steps = () =>
      footer()?.querySelectorAll('path')[1]?.getAttribute('d')?.match(/H/g)?.length ?? 0;
    await waitFor(() => {
      expect(footer()?.querySelector('[data-queue-depth]')).toHaveTextContent('2');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(QUEUE_SAMPLE_MS);
    });
    await waitFor(() => {
      expect(steps()).toBe(2);
    });
    act(() => {
      screen.getByRole('button', { name: 'Live updates', pressed: true }).click();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30 * 60_000);
    });
    act(() => {
      screen.getByRole('button', { name: 'Live updates', pressed: false }).click();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(QUEUE_SAMPLE_MS);
    });
    // The resume's own read (4) and the next (5); the two from before the pause are gone.
    await waitFor(() => {
      expect(footer()?.querySelector('[data-queue-depth]')).toHaveTextContent('5');
    });
    expect(steps()).toBe(2);
  });

  it('REQ-241, REQ-375: resuming after a long pause reads the queue at once and drops the old samples', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let due = 2;
    const { calls } = renderSignedIn({
      hash: '#/runs',
      routes: { 'GET /ops/health': () => json(200, report(due++)) },
    });
    const steps = () =>
      footer()?.querySelectorAll('path')[1]?.getAttribute('d')?.match(/H/g)?.length ?? 0;
    await waitFor(() => {
      expect(footer()?.querySelector('[data-queue-depth]')).toHaveTextContent('2');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(QUEUE_SAMPLE_MS);
    });
    await waitFor(() => {
      expect(steps()).toBe(2);
    });
    act(() => {
      screen.getByRole('button', { name: 'Live updates', pressed: true }).click();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30 * 60_000);
    });
    act(() => {
      screen.getByRole('button', { name: 'Live updates', pressed: false }).click();
    });
    // Read at once, not a sample later, so the pre-pause depths go before the graph redraws.
    await waitFor(() => {
      expect(footer()?.querySelector('[data-queue-depth]')).toHaveTextContent('4');
    });
    expect(healthReads(calls)).toHaveLength(3);
    expect(steps()).toBe(1);
  });
});
