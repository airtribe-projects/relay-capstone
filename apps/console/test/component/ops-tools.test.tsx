// @vitest-environment jsdom
import '../support/dom.js';
import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OPS_TOOLS } from '../../src/routes/ops-tools.js';
import { axeViolations } from '../support/axe.js';
import { apiError, json } from '../support/fake-api.js';
import { renderSignedIn } from '../support/render.js';

// The settings landing is System health (D-3220); the ops tools sit under it (D-3335).
const SYSTEM = '#/settings/admin';

/** The origin's own fetch, apart from the api client's: only Authelia's health is asked. */
function originAnswers(answer: () => Response | Promise<Response>) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', (input: string | URL | Request) => {
    const path = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push(path);
    return Promise.resolve(answer());
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('REQ-801: links from the console to the ops tools', () => {
  it('REQ-801: where the origin serves the ops sign-in, an admin gets every tool, each in a new tab', async () => {
    const calls = originAnswers(() => json(200, { status: 'OK' }));
    const { container } = renderSignedIn({ hash: SYSTEM });
    const heading = await screen.findByRole('heading', { name: 'Ops tools' });
    const panel = heading.closest('section');
    if (!(panel instanceof HTMLElement)) throw new Error('the Ops tools heading has no panel');
    const links = within(panel).getAllByRole('link');
    expect(links.map((a) => a.getAttribute('href'))).toEqual([
      '/grafana/d/relay-overview',
      '/grafana/d/relay-vps-host',
      '/grafana/explore',
      '/jaeger/search',
      '/prometheus/alerts',
      '/alertmanager/',
      '/pgweb/trial/',
      '/pgweb/multi/',
      '/docs',
    ]);
    expect(links.map((a) => a.textContent)).toEqual(
      OPS_TOOLS.map((t) => `${t.label} (opens in a new tab)`),
    );
    for (const a of links) {
      expect(a.getAttribute('target')).toBe('_blank');
      expect(a.getAttribute('rel')).toBe('noreferrer');
    }
    expect(calls).toEqual(['/authelia/api/health']);
    expect(await axeViolations(container)).toEqual([]);
  });

  it('REQ-801: anywhere else the panel stays away: a 404, a page that isn’t Authelia’s, or nothing listening', async () => {
    for (const answer of [
      () => json(404, { error: { code: 'not_found', message: 'Not found' } }),
      () =>
        new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } }),
      () => json(200, { status: 'starting' }),
      () => Promise.reject(new TypeError('fetch failed')),
    ]) {
      const calls = originAnswers(answer);
      const { unmount, queryClient } = renderSignedIn({ hash: SYSTEM });
      await screen.findByRole('heading', { name: 'Health' });
      // Until the answer has landed, a missing panel proves nothing.
      await waitFor(() => {
        expect(
          queryClient.getQueryCache().find({ queryKey: ['operator', 'ops-tools-served'] })?.state
            .status,
        ).not.toBe('pending');
      });
      expect(calls).toEqual(['/authelia/api/health']);
      expect(screen.queryByRole('heading', { name: 'Ops tools' })).toBeNull();
      unmount();
      vi.unstubAllGlobals();
    }
  });

  it('REQ-801: a graded deployment doesn’t ask', async () => {
    const calls = originAnswers(() => json(200, { status: 'OK' }));
    renderSignedIn({
      hash: SYSTEM,
      routes: { 'GET /ops/flags': () => json(200, { profile: 'graded', flags: [] }) },
    });
    await screen.findByText(/doesn't serve \/ops\/health/);
    expect(screen.queryByRole('heading', { name: 'Ops tools' })).toBeNull();
    expect(calls).toEqual([]);
  });

  it('REQ-801: a member who isn’t an admin doesn’t ask either', async () => {
    const calls = originAnswers(() => json(200, { status: 'OK' }));
    renderSignedIn({
      hash: SYSTEM,
      routes: { 'GET /audit-events?limit=1': () => apiError(403, 'forbidden', 'Viewer role') },
    });
    await screen.findByText('Only admins and owners can see system health.');
    expect(screen.queryByRole('heading', { name: 'Ops tools' })).toBeNull();
    expect(calls).toEqual([]);
  });
});
