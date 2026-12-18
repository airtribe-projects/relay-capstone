// @vitest-environment jsdom
import '../support/dom.js';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { axeViolations } from '../support/axe.js';
import { apiError, json, type Recorded, type Responder } from '../support/fake-api.js';
import { renderConsole, renderSignedIn } from '../support/render.js';

const CODE = 'Q'.repeat(40) + 'a-_';
const HASH = `#/link/slack/${CODE}`;
const PREVIEW = {
  slack_team_id: 'T0TEAM',
  slack_user_id: 'U0ANA',
  slack_user_name: 'ana.lima',
  slack_team_domain: 'acme',
  expires_at: '2026-12-06T10:10:00.000Z',
};
const LINK = {
  slack_team_id: 'T0TEAM',
  slack_user_id: 'U0ANA',
  linked_at: '2026-12-06T10:01:00.000Z',
};
const invalid = () =>
  json(422, {
    error: { code: 'slack_link_invalid', message: 'This link is unknown', request_id: 'r' },
  });

const bodyOf = (c: Recorded): unknown => JSON.parse(c.body ?? 'null');

function routes(over: Record<string, Responder> = {}): Record<string, Responder> {
  return {
    'POST /slack/links/preview': () => json(200, PREVIEW),
    'POST /slack/links': () => json(201, LINK),
    ...over,
  };
}

it('REQ-461: the link page shows whose Slack account the code is for, warns, and links only on confirm', async () => {
  const user = userEvent.setup();
  const { calls } = renderSignedIn({ hash: HASH, routes: routes() });
  const heading = await screen.findByRole('heading', { name: 'Link your Slack account' });
  const account = await screen.findByRole('list', { name: 'Slack account' });
  expect(account.textContent).toContain('@ana.lima');
  expect(account.textContent).toContain('U0ANA');
  expect(account.textContent).toContain('acme');
  expect(account.textContent).toContain('T0TEAM');
  expect(account.querySelector('time')).toHaveAttribute('datetime', PREVIEW.expires_at);
  expect(screen.getByText(/Only link your own Slack account/)).toBeVisible();
  await waitFor(() => {
    expect(heading).toHaveFocus();
  });
  const preview = calls.filter((c) => c.path === '/slack/links/preview');
  expect(preview.map((c) => bodyOf(c))).toEqual([{ code: CODE }]);
  // Nothing is spent by looking.
  expect(calls.some((c) => c.method === 'POST' && c.path === '/slack/links')).toBe(false);
  expect(await axeViolations(document.body)).toEqual([]);

  await user.click(screen.getByRole('button', { name: 'Link this Slack account' }));
  expect(await screen.findByRole('status')).toHaveTextContent(
    'Linked. Approve and Reject in Slack as @ana.lima now decide as you',
  );
  const sent = calls.filter((c) => c.method === 'POST' && c.path === '/slack/links');
  // The confirm names the account shown, so the api refuses a code for any other.
  expect(sent.map((c) => bodyOf(c))).toEqual([
    { code: CODE, slack_team_id: 'T0TEAM', slack_user_id: 'U0ANA' },
  ]);
  expect(screen.getByRole('link', { name: 'Go to the approvals inbox' })).toHaveAttribute(
    'href',
    '#/approvals',
  );
  expect(document.title).toBe('Link Slack · Relay');
});

it('REQ-461: an unknown, spent or expired code says to press in Slack again, and offers nothing to link', async () => {
  renderSignedIn({ hash: HASH, routes: routes({ 'POST /slack/links/preview': invalid }) });
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'This link is unknown, already used or expired',
  );
  expect(screen.queryByRole('button', { name: 'Link this Slack account' })).toBeNull();
});

it('REQ-461: a code refused at confirm (spent meanwhile, or for another account) ends the same way', async () => {
  const user = userEvent.setup();
  renderSignedIn({ hash: HASH, routes: routes({ 'POST /slack/links': invalid }) });
  await user.click(await screen.findByRole('button', { name: 'Link this Slack account' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'This link is unknown, already used or expired',
  );
});

it('REQ-461: a spent code never promises a new link to an account that may already be linked', async () => {
  const user = userEvent.setup();
  renderSignedIn({ hash: HASH, routes: routes({ 'POST /slack/links': invalid }) });
  await user.click(await screen.findByRole('button', { name: 'Link this Slack account' }));
  const alert = await screen.findByRole('alert');
  expect(alert).not.toHaveTextContent('Slack again, and Relay sends you a new link');
  expect(alert).toHaveTextContent('If your Slack account is already linked');
});

it('REQ-461: with Slack approvals off the page says so, and a failed confirm can be sent again', async () => {
  const off = renderSignedIn({
    hash: HASH,
    routes: routes({
      'POST /slack/links/preview': () =>
        json(404, { error: { code: 'not_found', message: 'Route not found', request_id: 'r' } }),
    }),
  });
  expect(await screen.findByText(/Slack approvals aren’t turned on/)).toBeVisible();
  off.unmount();

  const user = userEvent.setup();
  let fail = true;
  renderSignedIn({
    hash: HASH,
    routes: routes({
      'POST /slack/links': () =>
        fail
          ? json(500, { error: { code: 'internal', message: 'boom', request_id: 'r' } })
          : json(201, LINK),
    }),
  });
  await user.click(await screen.findByRole('button', { name: 'Link this Slack account' }));
  expect(await screen.findByRole('alert')).toBeVisible();
  fail = false;
  await user.click(screen.getByRole('button', { name: 'Link this Slack account' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Linked.');
});

it('REQ-461: a token tab gets Page not found and never calls the link routes', async () => {
  const { calls } = renderConsole({ hash: HASH });
  expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeVisible();
  expect(calls.some((c) => c.path.startsWith('/slack/'))).toBe(false);
});

it('REQ-461: a signed-out person who leaves for SSO from the link page comes back to it', async () => {
  const user = userEvent.setup();
  const first = renderConsole({
    hash: HASH,
    token: null,
    routes: {
      'GET /auth/methods': () => json(200, { local: true, oidc: true }),
      'GET /auth/session': () => apiError(401, 'unauthorized', 'No active session'),
    },
  });
  const sso = await screen.findByRole('link', { name: 'Sign in with your company SSO' });
  // jsdom can't leave the page; the provider's round trip is the second render below.
  const stay = (event: Event): void => {
    event.preventDefault();
  };
  window.addEventListener('click', stay);
  await user.click(sso);
  window.removeEventListener('click', stay);
  first.unmount();

  // The callback lands on the console's root with no hash.
  renderSignedIn({ hash: '', routes: routes() });
  expect(await screen.findByRole('heading', { name: 'Link your Slack account' })).toBeVisible();
  expect(window.location.hash).toBe(HASH);
});
