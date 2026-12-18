// @vitest-environment jsdom
import '../support/dom.js';
import { screen, waitFor, within } from '@testing-library/react';
import type { VersionList, WorkflowDiff } from '@relay/contract';
import { describe, expect, it } from 'vitest';
import { json, type Recorded } from '../support/fake-api.js';
import { runOf, workflowFor } from '../support/fixtures.js';
import { pageHeading, renderSignedIn } from '../support/render.js';

const WF = 'wf_expense_approval';
const VERSIONS = `/workflows/${WF}/versions`;

const history = (published: number, draftChanged = false): VersionList => ({
  workflow_id: WF,
  published_version: published,
  draft_changed: draftChanged,
  versions: [
    { version: 2, created_at: '2026-11-30T10:00:00.000Z', serving: published === 2, git: null },
    { version: 1, created_at: '2026-11-29T10:00:00.000Z', serving: published === 1, git: null },
  ],
  next_before: null,
});

const diff = (from: number | 'draft', to: number | 'draft'): WorkflowDiff => ({
  workflow_id: WF,
  from,
  to,
  changes: [{ path: ['limits', 'timeout_seconds'], kind: 'added', after: 120 }],
});

const run = () => runOf(WF, { status: 'succeeded' });
const versionOf = (ran: number | null, current: number | null) => ({
  run_id: 'run_1',
  workflow_id: WF,
  workflow_version: ran,
  current_version: current,
});

const paths = (calls: Recorded[]) => calls.map((c) => `${c.method} ${c.path}`);

/** The eyebrow's version note (D-3203): "· v1", read as "ran on v1", then any comparison link. */
const versionNote =
  (text: RegExp) =>
  (_content: string, el: Element | null): boolean =>
    el !== null &&
    el.querySelector(':scope > .visually-hidden')?.textContent === 'ran on ' &&
    text.test(el.textContent);

describe('run version (REQ-374)', () => {
  it('REQ-374: a run on an older version says so and links to that comparison', async () => {
    renderSignedIn({
      hash: '#/runs/run_1',
      routes: {
        'GET /runs/run_1': () => json(200, run()),
        'GET /runs/run_1/version': () => json(200, versionOf(1, 2)),
      },
    });
    await pageHeading('Run run_1');
    const note = await screen.findByText(versionNote(/^· ran on v1 \(current v2\)$/));
    const link = await within(note).findByRole('link', { name: 'current v2' });
    expect(link).toHaveAttribute('href', `#/workflows/${WF}?from=1&to=2`);
  });

  it('REQ-374: coming back to a run reads the serving version again', async () => {
    let current = 2;
    renderSignedIn({
      hash: '#/runs/run_1',
      routes: {
        'GET /runs/run_1': () => json(200, run()),
        'GET /runs/run_1/version': () => json(200, versionOf(1, current)),
      },
    });
    expect(await screen.findByRole('link', { name: 'current v2' })).toBeInTheDocument();
    // Rolled back to v1 elsewhere, then the run is opened again.
    current = 1;
    window.location.hash = '#/';
    await waitFor(() => {
      expect(screen.queryByRole('link', { name: 'current v2' })).toBeNull();
    });
    window.location.hash = '#/runs/run_1';
    expect(await screen.findByText(versionNote(/^· ran on v1$/))).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^current v/ })).toBeNull();
  });

  it('REQ-374: a run on the serving version names it with no comparison', async () => {
    renderSignedIn({
      hash: '#/runs/run_1',
      routes: {
        'GET /runs/run_1': () => json(200, run()),
        'GET /runs/run_1/version': () => json(200, versionOf(2, 2)),
      },
    });
    await pageHeading('Run run_1');
    expect(await screen.findByText(versionNote(/^· ran on v2$/))).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^current v/ })).toBeNull();
  });

  it('REQ-374: a run without a version, or a deployment without the route, shows no note', async () => {
    const { calls } = renderSignedIn({
      hash: '#/runs/run_1',
      routes: {
        'GET /runs/run_1': () => json(200, run()),
        'GET /runs/run_1/version': () => json(200, versionOf(null, 2)),
      },
    });
    await pageHeading('Run run_1');
    await screen.findByRole('link', { name: run().workflow_name });
    await waitFor(() => {
      expect(paths(calls)).toContain('GET /runs/run_1/version');
    });
    expect(screen.queryByText(versionNote(/ran on v/))).toBeNull();
    expect(paths(calls)).not.toContain(`GET ${VERSIONS}`);
  });

  it('REQ-374: a run on a workflow back in draft names its version with no link', async () => {
    renderSignedIn({
      hash: '#/runs/run_1',
      routes: {
        'GET /runs/run_1': () => json(200, run()),
        'GET /runs/run_1/version': () => json(200, versionOf(3, null)),
      },
    });
    expect(await screen.findByText(versionNote(/^· ran on v3$/))).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /^current v/ })).toBeNull();
  });

  it('REQ-374: the comparison link opens the workflow page on those two versions', async () => {
    const { calls } = renderSignedIn({
      hash: `#/workflows/${WF}?from=1&to=2`,
      routes: {
        [`GET /workflows/${WF}`]: () => json(200, workflowFor(WF)),
        [`GET /stats/workflows?workflowId=${WF}`]: () =>
          json(200, {
            from: '2026-11-30T12:00:00.000Z',
            to: '2026-12-01T12:00:00.000Z',
            workflows: [],
          }),
        [`GET ${VERSIONS}`]: () => json(200, history(2, true)),
        [`GET /workflows/${WF}/diff?from=1&to=2`]: () => json(200, diff(1, 2)),
        [`GET /workflows/${WF}/diff?from=2&to=draft`]: () => json(200, diff(2, 'draft')),
        [`GET /audit-events?targetType=workflow&targetId=${WF}`]: () =>
          json(200, { events: [], next_cursor: null }),
      },
    });
    expect(await screen.findByText('1 change from version 1 to version 2.')).toBeVisible();
    expect(paths(calls)).not.toContain(`GET /workflows/${WF}/diff?from=2&to=draft`);
  });

  it('REQ-374: a linked version older than the loaded history still opens that comparison', async () => {
    renderSignedIn({
      hash: `#/workflows/${WF}?from=1&to=3`,
      routes: {
        [`GET /workflows/${WF}`]: () => json(200, workflowFor(WF)),
        [`GET /stats/workflows?workflowId=${WF}`]: () =>
          json(200, {
            from: '2026-11-30T12:00:00.000Z',
            to: '2026-12-01T12:00:00.000Z',
            workflows: [],
          }),
        // The first page stops at version 2; version 1 is behind Load more.
        [`GET ${VERSIONS}`]: () =>
          json(200, {
            ...history(3),
            published_version: 3,
            versions: [
              { version: 3, created_at: '2026-12-01T10:00:00.000Z', serving: true, git: null },
              { version: 2, created_at: '2026-11-30T10:00:00.000Z', serving: false, git: null },
            ],
            next_before: 2,
          }),
        [`GET /workflows/${WF}/diff?from=1&to=3`]: () => json(200, diff(1, 3)),
        [`GET /workflows/${WF}/diff?from=2&to=3`]: () => json(200, diff(2, 3)),
        [`GET /audit-events?targetType=workflow&targetId=${WF}`]: () =>
          json(200, { events: [], next_cursor: null }),
      },
    });
    expect(await screen.findByText('1 change from version 1 to version 3.')).toBeVisible();
    expect(screen.getByRole('combobox', { name: 'From' })).toHaveValue('1');
  });
});
