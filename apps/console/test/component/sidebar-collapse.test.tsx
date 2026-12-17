// @vitest-environment jsdom
import '../support/dom.js';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it } from 'vitest';
import { json, type Recorded } from '../support/fake-api.js';
import { renderSignedIn, TEST_SESSION } from '../support/render.js';

const KEY = `relay.sidebar.${TEST_SESSION.user.id}`;
const FLAGS = { profile: 'production', flags: [] };
const mainNav = () => screen.findByRole('navigation', { name: 'Main' });
/** The control at the column's foot; the brand mark above carries the same name (D-2990). */
async function toggle(name: RegExp | string): Promise<HTMLElement> {
  const foot = (await screen.findAllByRole('button', { name })).at(-1);
  if (foot === undefined) throw new Error('no sidebar toggle');
  return foot;
}
async function brandToggle(): Promise<HTMLElement> {
  await mainNav();
  const brand = document.querySelector<HTMLElement>('[data-brand-toggle]');
  if (brand === null) throw new Error('no brand toggle');
  return brand;
}
function column(nav: HTMLElement): HTMLElement {
  const parent = nav.parentElement;
  if (parent === null) throw new Error('nav has no column');
  return parent;
}
function frame(nav: HTMLElement): HTMLElement {
  const parent = column(nav).parentElement;
  if (parent === null) throw new Error('column has no frame');
  return parent;
}
const healthReads = (calls: Recorded[]) => calls.filter((c) => c.path === '/ops/health');

afterEach(() => {
  window.localStorage.removeItem(KEY);
});

describe('collapsible sidebar', () => {
  it('REQ-241: the toggle collapses the sidebar to an icon rail, says so, and the choice survives a reload', async () => {
    const user = userEvent.setup();
    const first = renderSignedIn({ hash: '#/runs' });
    const nav = await mainNav();
    const button = await toggle('Collapse sidebar');
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(button).toHaveAttribute('aria-controls', nav.id);
    expect(frame(nav)).toHaveClass('md:grid-cols-[14.5rem_minmax(0,1fr)]');
    await user.click(button);
    expect(await toggle('Expand sidebar')).toHaveAttribute('aria-expanded', 'false');
    expect(frame(nav)).toHaveClass('md:grid-cols-[3.5rem_minmax(0,1fr)]');
    expect(window.localStorage.getItem(KEY)).toBe('collapsed');
    first.unmount();

    renderSignedIn({ hash: '#/runs' });
    const again = await mainNav();
    // Read before the first paint: the rail is there on the first render, with no flash.
    expect(frame(again)).toHaveClass('md:grid-cols-[3.5rem_minmax(0,1fr)]');
    await user.click(await toggle('Expand sidebar'));
    expect(frame(again)).toHaveClass('md:grid-cols-[14.5rem_minmax(0,1fr)]');
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it('REQ-241: collapsed, each link keeps its name, a tooltip and its place in the tab order; Off is still announced', async () => {
    const user = userEvent.setup();
    window.localStorage.setItem(KEY, 'collapsed');
    renderSignedIn({ hash: '#/runs', routes: { 'GET /ops/flags': () => json(200, FLAGS) } });
    const nav = await mainNav();
    const templates = await within(nav).findByRole('link', { name: 'Templates, Off' });
    expect(templates).toHaveAttribute('title', 'Templates (off)');
    const runs = within(nav).getByRole('link', { name: 'Runs' });
    expect(runs).toHaveAttribute('title', 'Runs');
    // The words leave the view from md up only; a phone keeps its strip of words.
    const label = runs.querySelector('[data-nav-label]');
    expect(label).toHaveClass('md:sr-only');
    expect(label).not.toHaveClass('sr-only');
    // Group names give way to a hairline between groups.
    const groups = nav.querySelectorAll('[data-nav-group]');
    for (const group of groups) expect(group).toHaveClass('md:sr-only');
    const rules = nav.querySelectorAll('[data-nav-rule]');
    expect(rules).toHaveLength(groups.length);
    for (const rule of rules) expect(rule).toHaveClass('md:block', 'border-t');
    const links = within(nav).getAllByRole('link');
    links[0]?.focus();
    for (let i = 1; i < links.length; i++) await user.tab();
    expect(document.activeElement).toBe(links.at(-1));
  });

  it('REQ-241: collapsed, the approvals count sits over the icon and the queue footer and workspace card leave', async () => {
    window.localStorage.setItem(KEY, 'collapsed');
    const { calls } = renderSignedIn({
      hash: '#/runs',
      routes: {
        'GET /approvals?status=pending&limit=50': () =>
          json(200, {
            approvals: [
              {
                id: 'apr_1',
                run_id: 'run_1',
                workflow_id: 'wf_1',
                node_id: 'gate',
                step_seq: 2,
                message: 'Approve?',
                status: 'pending',
                decided_by: null,
                decided_at: null,
                created_at: '2026-11-30T11:00:00.000Z',
              },
            ],
            next_cursor: null,
          }),
      },
    });
    const nav = await mainNav();
    const approvals = await within(nav).findByRole('link', { name: 'Approvals, 1 waiting' });
    expect(approvals.querySelector('[data-nav-count]')).toHaveClass('md:absolute');
    await screen.findByRole('heading', { level: 1, name: 'Runs' });
    expect(document.querySelector('[data-workspace-card]')).toBeNull();
    expect(document.querySelector('[data-queue-footer]')).toBeNull();
    expect(healthReads(calls)).toHaveLength(0);
  });

  it('REQ-241: the builder hides the sidebar in both states, and leaving it brings back the saved one', async () => {
    window.localStorage.setItem(KEY, 'collapsed');
    renderSignedIn({ hash: '#/workflows/wf_1/builder' });
    const nav = await mainNav();
    await waitFor(() => {
      expect(column(nav)).toHaveClass('hidden!');
    });
    window.location.hash = '#/runs';
    await screen.findByRole('heading', { level: 1, name: 'Runs' });
    expect(column(nav)).not.toHaveClass('hidden!');
    expect(frame(nav)).toHaveClass('md:grid-cols-[3.5rem_minmax(0,1fr)]');
  });

  it('REQ-241: the relay mark is a button that collapses and expands the sidebar, by click, Enter or Space', async () => {
    const user = userEvent.setup();
    renderSignedIn({ hash: '#/runs' });
    const nav = await mainNav();
    const brand = await brandToggle();
    expect(brand.tagName).toBe('BUTTON');
    expect(brand).toHaveAttribute('type', 'button');
    expect(brand).toHaveAccessibleName('Collapse sidebar');
    expect(brand).toHaveAttribute('aria-expanded', 'true');
    expect(brand).toHaveAttribute('aria-controls', nav.id);
    // Not inside anything hidden from assistive tech, and the global focus ring is left alone.
    expect(brand.closest('[aria-hidden="true"]')).toBeNull();
    expect(brand.className).not.toMatch(/outline-(none|0)\b/);

    await user.click(brand);
    expect(frame(nav)).toHaveClass('md:grid-cols-[3.5rem_minmax(0,1fr)]');
    expect(brand).toHaveAttribute('aria-expanded', 'false');
    expect(brand).toHaveAccessibleName('Expand sidebar');
    expect(await toggle('Expand sidebar')).toHaveAttribute('aria-expanded', 'false');

    brand.focus();
    await user.keyboard('{Enter}');
    expect(frame(nav)).toHaveClass('md:grid-cols-[14.5rem_minmax(0,1fr)]');
    expect(brand).toHaveAttribute('aria-expanded', 'true');
    await user.keyboard(' ');
    expect(frame(nav)).toHaveClass('md:grid-cols-[3.5rem_minmax(0,1fr)]');
    expect(brand).toHaveAttribute('aria-expanded', 'false');
    expect(window.localStorage.getItem(KEY)).toBe('collapsed');
  });

  it('REQ-241: the nav sits under the workspace card and the collapse control at the column foot', async () => {
    renderSignedIn({ hash: '#/runs' });
    const nav = await mainNav();
    await waitFor(() => {
      expect(document.querySelector('[data-workspace-card]')).not.toBeNull();
    });
    expect(nav.previousElementSibling).toHaveAttribute('data-workspace-card');
    const foot = await toggle('Collapse sidebar');
    expect(nav.compareDocumentPosition(foot) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The phone strip's order-2 must not apply inside the md column, or the nav drops below the foot.
    expect(nav).toHaveClass('order-2', 'md:order-none');
  });

  it('REQ-241: from md up the sidebar stays in view at full viewport height and scrolls on its own', async () => {
    renderSignedIn({ hash: '#/runs' });
    const nav = await mainNav();
    expect(column(nav)).toHaveClass(
      'md:sticky',
      'md:top-0',
      'md:h-dvh',
      'md:self-start',
      'md:overflow-y-auto',
    );
    // A phone keeps its strip under the top bar, scrolling with the page.
    expect(column(nav)).not.toHaveClass('sticky');
  });
});
