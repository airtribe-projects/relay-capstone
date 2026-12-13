// @vitest-environment jsdom
import '../support/dom.js';
import { screen, waitFor } from '@testing-library/react';
import type { RunList } from '@relay/contract';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiError, json, type Responder } from '../support/fake-api.js';
import { runOf, summaryOf } from '../support/fixtures.js';
import { renderSignedIn } from '../support/render.js';

const NOW = new Date('2026-12-01T12:30:00.000Z');
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

const FROM_24H = '2026-11-30T13:00:00.000Z';
const enc = encodeURIComponent;
const STATS = `GET /stats?from=${enc(FROM_24H)}&bucket=hour`;
const ATTENTION = `GET /runs?status=failed%2Ccancelled&createdFrom=${enc(FROM_24H)}`;
const PENDING = 'GET /approvals?status=pending&limit=50';
const zero = { queued: 0, running: 0, waiting_approval: 0, succeeded: 0, failed: 0, cancelled: 0 };
const stats = {
  from: FROM_24H,
  to: NOW.toISOString(),
  bucket: 'hour',
  runs: {
    total: 3,
    by_status: { ...zero, succeeded: 3 },
    by_trigger: { manual: 3 },
  },
  success_rate: 1,
  duration_ms: { p50: 1500, p95: 2000 },
  ai_tokens_used: 0,
  approvals_pending: 0,
  series: [],
};
const noRuns: RunList = { runs: [], next_cursor: null };
const someRuns: RunList = {
  runs: [summaryOf(runOf('wf_expense_approval', { run_id: 'run_1', status: 'succeeded' }))],
  next_cursor: null,
};
const noApprovals = { approvals: [], next_cursor: null };

function routes(over: Record<string, Responder> = {}): Record<string, Responder> {
  return {
    'GET /ops/flags': () => json(200, { profile: 'graded', flags: [] }),
    [STATS]: () => json(200, stats),
    'GET /runs': () => json(200, someRuns),
    [ATTENTION]: () => json(200, noRuns),
    [PENDING]: () => json(200, noApprovals),
    ...over,
  };
}

const heading = (name: string) => screen.queryByRole('heading', { name });

describe('overview layout stability (REQ-248)', () => {
  it('REQ-248: the sections below the top row wait for the attention reads, then appear', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    renderSignedIn({
      hash: '',
      routes: routes({
        [PENDING]: async () => {
          await gate;
          return json(200, noApprovals);
        },
      }),
    });
    await screen.findByRole('heading', { name: 'Needs attention' });
    // The stats have answered; only the approvals read is out.
    await waitFor(() => {
      expect(document.querySelector('[data-lead]')).not.toBeNull();
    });
    expect(heading('Getting started')).toBeNull();
    expect(heading('Recent runs')).toBeNull();
    expect(screen.queryByText('AI spend this month')).toBeNull();
    release();
    expect(await screen.findByRole('heading', { name: 'Recent runs' })).toBeDefined();
    expect(await screen.findByRole('heading', { name: 'Getting started' })).toBeDefined();
  });

  it('REQ-248: a failed attention read still lets the lower sections appear', async () => {
    renderSignedIn({
      hash: '',
      routes: routes({ [PENDING]: () => apiError(500, 'internal', 'boom') }),
    });
    expect(await screen.findByRole('heading', { name: 'Recent runs' })).toBeDefined();
  });

  it('REQ-248: a failed stats read still lets the lower sections appear', async () => {
    renderSignedIn({
      hash: '',
      routes: routes({ [STATS]: () => apiError(500, 'internal', 'boom') }),
    });
    expect(await screen.findByRole('heading', { name: 'Recent runs' })).toBeDefined();
  });

  it('REQ-248: while the stats are pending the lead line holds its space', async () => {
    renderSignedIn({
      hash: '',
      routes: routes({ [STATS]: () => new Promise<Response>(() => undefined) }),
    });
    await screen.findByRole('heading', { level: 1, name: 'Overview' });
    expect(document.querySelector('[data-lead-slot]')).not.toBeNull();
    expect(document.querySelector('[data-lead]')).toBeNull();
  });

  it('REQ-248: a tile keeps its change line before the prior window answers', async () => {
    renderSignedIn({
      hash: '',
      routes: routes({
        // Every other stats read (the prior window) never answers.
        'GET /stats': () => new Promise<Response>(() => undefined),
      }),
    });
    await waitFor(() => {
      expect(document.querySelector('[data-lead]')).not.toBeNull();
    });
    const lines = document.querySelectorAll('dd[data-change-line]');
    // Runs, Success rate and Failed each hold one, empty until the prior numbers arrive.
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(line.textContent).toBe('');
      // jsdom has no layout: the class is what holds the line's height in the browser.
      expect(line.className).toMatch(/\bmin-h-4\b/);
    }
  });
});
