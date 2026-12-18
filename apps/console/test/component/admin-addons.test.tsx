// @vitest-environment jsdom
import '../support/dom.js';
import { resolveProfile } from '@relay/contract';
import { screen, within, type BoundFunctions, type queries } from '@testing-library/react';
import { expect, it } from 'vitest';
import { axeViolations } from '../support/axe.js';
import { json } from '../support/fake-api.js';
import { renderSignedIn } from '../support/render.js';

function bootWith(env: Record<string, string>): unknown {
  const boot = resolveProfile(env, 'api');
  if (!boot.ok) throw new Error('Invalid test boot configuration');
  return { profile: boot.profile, flags: boot.flags };
}

function openAddons(boot: unknown): ReturnType<typeof renderSignedIn> {
  return renderSignedIn({
    hash: '#/settings/admin/addons',
    routes: { 'GET /ops/flags': () => json(200, boot) },
  });
}

async function card(name: string): Promise<BoundFunctions<typeof queries>> {
  return within(await screen.findByRole('region', { name }));
}

it('REQ-798: Add-ons under System shows each add-on with its status and source from the boot flags', async () => {
  const { calls } = openAddons(
    bootWith({ RELAY_PROFILE: 'production', RELAY_AI_GATEWAY: 'true', RELAY_SUPPORT_DESK: 'true' }),
  );
  expect(await screen.findByRole('heading', { name: 'Add-ons', level: 1 })).toBeInTheDocument();
  const system = screen.getByRole('heading', { name: 'Data and control', level: 2 }).parentElement;
  if (system === null) throw new Error('Missing Data and control navigation group');
  expect(within(system).getByRole('link', { name: 'Add-ons' })).toHaveAttribute(
    'aria-current',
    'page',
  );

  const prism = await card('Prism AI gateway');
  expect(prism.getByText('Status').nextElementSibling).toHaveTextContent(/^On$/);
  expect(prism.getByText('Source').nextElementSibling).toHaveTextContent(
    'Environment variable RELAY_AI_GATEWAY',
  );
  const compiler = await card('NL workflow compiler');
  expect(compiler.getByText('Status').nextElementSibling).toHaveTextContent(/^Off$/);
  expect(compiler.getByText('Source').nextElementSibling).toHaveTextContent(
    'Profile default NL_COMPILER_ENABLED',
  );
  const desk = await card('TrustDesk support triage');
  expect(desk.getByText('Status').nextElementSibling).toHaveTextContent(/^On$/);
  expect(desk.getByText('Source').nextElementSibling).toHaveTextContent(
    'Environment variable RELAY_SUPPORT_DESK',
  );
  // Status comes from the boot flags alone: no add-on api is asked.
  expect(calls.every(({ method }) => method === 'GET')).toBe(true);
  expect(calls.some(({ path }) => path.startsWith('/ai/') || path.startsWith('/showcases'))).toBe(
    false,
  );
  expect(await axeViolations(document.body)).toEqual([]);
});

it('REQ-798, REQ-562: the NL compiler card is on only in production with NL_COMPILER_ENABLED', async () => {
  openAddons(bootWith({ RELAY_PROFILE: 'production', NL_COMPILER_ENABLED: 'true' }));
  const on = await card('NL workflow compiler');
  expect(on.getByText('Status').nextElementSibling).toHaveTextContent(/^On$/);
  expect(on.getByRole('link', { name: 'Start from plain English' })).toHaveAttribute(
    'href',
    expect.stringContaining('#/describe'),
  );
  expect(on.getByRole('link', { name: "Describe it in the builder's workflows" })).toHaveAttribute(
    'href',
    expect.stringContaining('#/workflows'),
  );
});

it('REQ-798: in the core profile every add-on reads off and says it needs production', async () => {
  openAddons(bootWith({ NL_COMPILER_ENABLED: 'true' }));
  for (const name of ['Prism AI gateway', 'NL workflow compiler', 'TrustDesk support triage']) {
    const addon = await card(name);
    expect(addon.getByText('Status').nextElementSibling).toHaveTextContent(/^Off$/);
    expect(addon.getByText(/needs the production profile/)).toBeInTheDocument();
  }
  // Graded leaves the support desk flag out of its report, so its source is not claimed.
  const desk = await card('TrustDesk support triage');
  expect(desk.getByText('Source').nextElementSibling).toHaveTextContent(
    'Not reported RELAY_SUPPORT_DESK',
  );
});

it('REQ-798: env-only settings are read-only names with a reason, and no value is shown', async () => {
  openAddons(bootWith({ RELAY_PROFILE: 'production', RELAY_AI_GATEWAY: 'true' }));
  const prism = await card('Prism AI gateway');
  for (const name of [
    'AI_GATEWAY_ADMIN_URL',
    'AI_GATEWAY_ADMIN_TOKEN',
    'AI_GATEWAY_TIMEOUT_MS',
    'AI_GATEWAY_TRUSTED_LOCAL_ADMIN_ORIGIN',
    'RELAY_BYOK_GATEWAY_URL',
    'RELAY_BYOK_GATEWAY_KEY',
    'PRISM_BYOK_ALLOWLIST',
  ]) {
    const row = prism.getByText(name, { selector: 'code' }).closest('li');
    if (row === null) throw new Error(`Missing env row ${name}`);
    expect(row.textContent.length).toBeGreaterThan(name.length + 10);
  }
  expect(prism.getByRole('link', { name: 'Manage in Admin > AI' })).toHaveAttribute(
    'href',
    expect.stringContaining('#/settings/admin/ai'),
  );
  const desk = await card('TrustDesk support triage');
  expect(desk.getByRole('link', { name: 'Open the Support desk' })).toHaveAttribute(
    'href',
    expect.stringContaining('#/showcases/support'),
  );
  const section = within(screen.getByRole('region', { name: 'Add-ons' }));
  expect(section.queryByRole('textbox')).not.toBeInTheDocument();
  expect(section.queryByRole('switch')).not.toBeInTheDocument();
  expect(section.queryByRole('button')).not.toBeInTheDocument();
});

it('REQ-798: Admin > AI is offered only while the gateway is on', async () => {
  openAddons(bootWith({ RELAY_PROFILE: 'production' }));
  const prism = await card('Prism AI gateway');
  expect(prism.getByText('Status').nextElementSibling).toHaveTextContent(/^Off$/);
  expect(prism.queryByRole('link', { name: 'Manage in Admin > AI' })).not.toBeInTheDocument();
  expect(prism.getByText('Used in').nextElementSibling).toHaveTextContent(
    'Turn on RELAY_AI_GATEWAY',
  );
});

it('REQ-798, REQ-562: the compiler card names what each model mode needs to start', async () => {
  openAddons(bootWith({ RELAY_PROFILE: 'production' }));
  const compiler = await card('NL workflow compiler');
  expect(compiler.getByText(/The production profile and a model/)).toHaveTextContent(
    'AI_MODEL with its API key on the api, or recorded answers with NL_COMPILER_AI=recorded, AI_MODEL and NL_COMPILER_RECORDINGS_FILE.',
  );
  const row = compiler.getByText('NL_COMPILER_RECORDINGS_FILE', { selector: 'li > code' });
  expect(row.closest('li')).toHaveTextContent(/recorded answers/);
});
