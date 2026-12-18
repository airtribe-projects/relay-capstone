// @vitest-environment jsdom
import '../support/dom.js';
import { cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Account } from '@relay/contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { axeViolations } from '../support/axe.js';
import { apiError, json, type Recorded, type Responder } from '../support/fake-api.js';
import { pageHeading, renderSignedIn } from '../support/render.js';

const AT = '2026-12-01T10:00:00.000Z';
const ACCOUNT: Account = {
  id: 'usr_1',
  email: 'ops@example.com',
  display_name: 'Ops',
  email_verified: true,
  has_password: true,
  totp_enabled: false,
  totp_required: true,
  identities: [],
  sole_owner_of: [],
  created_at: AT,
};
const OPTIONAL: Account = { ...ACCOUNT, totp_required: false };

const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const enrolment = (expiresAt = new Date(Date.now() + 600_000).toISOString()) => ({
  secret: SECRET,
  otpauth_uri: `otpauth://totp/Relay:ops%40example.com?secret=${SECRET}`,
  expires_at: expiresAt,
});

const sent = (calls: Recorded[], method: string, path: string): unknown =>
  JSON.parse(calls.find((c) => c.method === method && c.path === path)?.body ?? 'null');
const count = (calls: Recorded[], method: string, path: string): number =>
  calls.filter((c) => c.method === method && c.path === path).length;

function open(
  account: Account = ACCOUNT,
  routes: Record<string, Responder> = {},
  hash = '#/two-step',
) {
  return renderSignedIn({
    hash,
    routes: {
      'GET /account': () => json(200, account),
      'POST /account/totp': () => json(201, enrolment()),
      ...routes,
    },
  });
}

const current = (): string | null =>
  screen.getByRole('list', { name: 'Set-up progress' }).querySelector('[aria-current="step"]')
    ?.textContent ?? null;

async function startWith(password = 'my-password-1'): Promise<void> {
  const user = userEvent.setup();
  await user.type(await screen.findByLabelText('Current password'), password);
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  await screen.findByRole('heading', { name: 'Add Relay to your authenticator app' });
}

async function toConfirm(): Promise<void> {
  await startWith();
  await userEvent.setup().click(screen.getByRole('button', { name: 'It’s added' }));
  await screen.findByRole('heading', { name: 'Enter the code from the app' });
}

const firstBox = (): HTMLElement => screen.getByRole('textbox', { name: 'Digit 1 of 6' });

afterEach(() => {
  vi.useRealTimers();
});

describe('guided two-step set-up (REQ-799)', () => {
  it('REQ-799: walks Why, Scan, Confirm and Done, sending the password and then the digits only', async () => {
    const user = userEvent.setup();
    let enabled = false;
    const view = open(
      ACCOUNT,
      {
        'GET /account': () => json(200, { ...ACCOUNT, totp_enabled: enabled }),
        'POST /account/totp/confirm': () => {
          enabled = true;
          return new Response(null, { status: 204 });
        },
      },
      '#/two-step?from=%2Fruns',
    );
    await pageHeading('Set up two-step sign-in');
    expect(document.title).toBe('Set up two-step sign-in · Relay');
    expect(
      await screen.findByText(/Required: an organization you share requires it/),
    ).toBeInTheDocument();
    // Screen readers hear the position, not just the name.
    expect(current()).toBe('Step 1 of 4: Why');

    await startWith();
    // Each step's heading takes focus, and the stepper moves with it.
    expect(
      screen.getByRole('heading', { name: 'Add Relay to your authenticator app' }),
    ).toHaveFocus();
    expect(current()).toContain('Scan');
    expect(screen.getByText('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'open it in the app' })).toHaveAttribute(
      'href',
      enrolment().otpauth_uri,
    );
    expect(screen.getByRole('img', { name: /QR code to add Relay/ })).toBeInTheDocument();
    expect(await axeViolations(document.body)).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'It’s added' }));
    expect(
      await screen.findByRole('heading', { name: 'Enter the code from the app' }),
    ).toHaveFocus();
    expect(current()).toContain('Confirm');
    expect(firstBox()).toHaveAttribute('inputmode', 'numeric');
    expect(firstBox()).toHaveAttribute('autocomplete', 'one-time-code');
    // A paste of the app's "123 456" fills all six boxes.
    await user.click(firstBox());
    await user.paste('123 456');
    expect(screen.getByRole('textbox', { name: 'Digit 6 of 6' })).toHaveValue('6');
    await user.keyboard('{Enter}');

    expect(await screen.findByRole('heading', { name: 'Two-step is on' })).toHaveFocus();
    expect(current()).toContain('Done');
    expect(sent(view.calls, 'POST', '/account/totp')).toEqual({ password: 'my-password-1' });
    expect(sent(view.calls, 'POST', '/account/totp/confirm')).toEqual({ code: '123456' });
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => {
      expect(window.location.hash).toBe('#/runs');
    });
  });

  it('REQ-799: two-step turned on in another tab ends the guide on Done with a way out', async () => {
    let enabled = false;
    open(ACCOUNT, {
      'GET /account': () => json(200, { ...ACCOUNT, totp_enabled: enabled }),
      'POST /account/totp': () => {
        enabled = true;
        return apiError(409, 'totp_already_enabled', 'already on');
      },
    });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('Current password'), 'my-password-1');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('heading', { name: 'Two-step is on' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Current password')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await waitFor(() => {
      expect(window.location.hash).toBe('#/');
    });
  });

  it('REQ-799: a required user gets no Skip; an optional user can skip and leave', async () => {
    open(ACCOUNT);
    await screen.findByLabelText('Current password');
    expect(screen.queryByRole('button', { name: 'Skip for now' })).toBeNull();
    cleanup();

    const view = open(OPTIONAL, {}, '#/two-step?from=%2Fapprovals');
    expect(await screen.findByText(/Optional: you can skip it now/)).toBeInTheDocument();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Skip for now' }));
    await waitFor(() => {
      expect(window.location.hash).toBe('#/approvals');
    });
    expect(count(view.calls, 'POST', '/account/totp')).toBe(0);
  });

  it('REQ-799: a wrong code clears the boxes and says why; a lockout says to wait', async () => {
    const user = userEvent.setup();
    let answer = (): Response => apiError(400, 'totp_code_invalid', 'That code is wrong');
    open(ACCOUNT, { 'POST /account/totp/confirm': () => answer() });
    await toConfirm();
    await user.click(firstBox());
    await user.keyboard('111111');
    await user.click(screen.getByRole('button', { name: 'Turn on two-step' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That code is wrong');
    expect(firstBox()).toHaveValue('');
    answer = () => apiError(429, 'rate_limited', 'Too many attempts', { 'retry-after': '600' });
    await user.click(firstBox());
    await user.keyboard('222222');
    await user.click(screen.getByRole('button', { name: 'Turn on two-step' }));
    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent('Wait a few minutes');
    });
  });

  it('REQ-799: a lapsed set-up says so, offers Start again and sends no code', async () => {
    const user = userEvent.setup();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-13T10:00:00.000Z'));
    const view = open(ACCOUNT, {
      'POST /account/totp': () => json(201, enrolment('2026-12-13T10:10:00.000Z')),
    });
    await toConfirm();
    vi.setSystemTime(new Date('2026-12-13T10:11:00.000Z'));
    await user.click(firstBox());
    await user.keyboard('123456');
    await user.click(screen.getByRole('button', { name: 'Turn on two-step' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This set-up has expired');
    expect(count(view.calls, 'POST', '/account/totp/confirm')).toBe(0);
    await user.click(screen.getByRole('button', { name: 'Start again' }));
    expect(await screen.findByRole('heading', { name: 'Why two-step' })).toHaveFocus();
    expect(current()).toContain('Why');
    expect(screen.getByLabelText('Current password')).toHaveValue('');
  });

  it('REQ-799: Back returns a step, and the key is held by the page alone', async () => {
    const user = userEvent.setup();
    const view = open();
    await toConfirm();
    const cached = JSON.stringify([
      view.queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state),
      view.queryClient
        .getMutationCache()
        .getAll()
        .map((m) => m.state),
    ]);
    expect(cached).not.toContain(SECRET);
    expect(cached).not.toContain('my-password-1');
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(
      await screen.findByRole('heading', { name: 'Add Relay to your authenticator app' }),
    ).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('heading', { name: 'Why two-step' })).toHaveFocus();
    expect(screen.queryByText(/JBSW Y3DP/)).toBeNull();
  });

  it('REQ-799: Back waits while a code is being checked, so no second key can be started', async () => {
    const user = userEvent.setup();
    let answer: (r: Response) => void = () => undefined;
    const view = open(ACCOUNT, {
      'POST /account/totp/confirm': () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    });
    await toConfirm();
    await user.click(firstBox());
    await user.keyboard('123456');
    await user.click(screen.getByRole('button', { name: 'Turn on two-step' }));
    await screen.findByRole('button', { name: 'Checking...' });
    expect(screen.getByRole('button', { name: 'Back' })).toBeDisabled();
    answer(apiError(400, 'totp_code_invalid', 'That code is wrong'));
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Back' })).toBeEnabled();
    });
    expect(count(view.calls, 'POST', '/account/totp')).toBe(1);
  });

  it('REQ-799: in the core profile a refused page links to the guide and loads once it is on', async () => {
    const user = userEvent.setup();
    let enabled = false;
    const view = renderSignedIn({
      hash: '#/runs',
      routes: {
        // The production profile puts the guide in the page's place instead (two-step-gate test).
        'GET /ops/flags': () => json(200, { profile: 'graded', flags: [] }),
        'GET /runs': () =>
          enabled
            ? json(200, { runs: [], next_cursor: null })
            : apiError(403, 'totp_enrolment_required', 'Turn on TOTP on your account page first.'),
        'GET /account': () => json(200, { ...ACCOUNT, totp_enabled: enabled }),
        'POST /account/totp': () => json(201, enrolment()),
        'POST /account/totp/confirm': () => {
          enabled = true;
          return new Response(null, { status: 204 });
        },
      },
    });
    const link = await screen.findByRole('link', { name: 'Set up two-step sign-in' });
    expect(link).toHaveAttribute('href', '#/two-step?from=%2Fruns');
    await user.click(link);
    await toConfirm();
    await user.click(firstBox());
    await user.keyboard('123456');
    await user.click(screen.getByRole('button', { name: 'Turn on two-step' }));
    await user.click(await screen.findByRole('button', { name: 'Continue' }));
    await waitFor(() => {
      expect(window.location.hash).toBe('#/runs');
    });
    await waitFor(() => {
      expect(screen.queryByRole('link', { name: 'Set up two-step sign-in' })).toBeNull();
    });
    expect(count(view.calls, 'GET', '/runs')).toBeGreaterThanOrEqual(2);
  });

  it('REQ-799: two-step already on, or a provider-only account, gets no set-up', async () => {
    open({ ...ACCOUNT, totp_enabled: true });
    expect(await screen.findByText(/Two-step is already on/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Current password')).toBeNull();
    cleanup();
    open({ ...ACCOUNT, has_password: false });
    expect(await screen.findByText(/signs in with a provider only/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Current password')).toBeNull();
  });

  it('REQ-799: the Account card offers the guide only with a password and two-step off', async () => {
    const at = (account: Account) =>
      renderSignedIn({
        hash: '#/settings/account',
        routes: { 'GET /account': () => json(200, account) },
      });
    at(ACCOUNT);
    expect(await screen.findByRole('link', { name: 'Use the guided set-up' })).toHaveAttribute(
      'href',
      '#/two-step',
    );
    for (const other of [
      { ...ACCOUNT, totp_enabled: true },
      { ...ACCOUNT, has_password: false },
    ]) {
      cleanup();
      at(other);
      await screen.findByRole('heading', { name: 'Two-step sign-in' });
      expect(screen.queryByRole('link', { name: 'Use the guided set-up' })).toBeNull();
    }
  });
});
