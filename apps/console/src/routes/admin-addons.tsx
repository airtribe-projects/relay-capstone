import { Link } from '@tanstack/react-router';
import type { JSX, ReactNode } from 'react';
import type { FlagName, FlagsResponse } from '@relay/contract';
import { Panel } from '../components/panel.js';
import { aiGatewayEnabled, nlCompilerEnabled, supportDeskEnabled } from '../hooks/use-profile.js';

interface EnvOnly {
  name: string;
  why: string;
}

interface Addon {
  id: string;
  title: string;
  flag: FlagName;
  on: (boot: FlagsResponse) => boolean;
  needs: ReactNode;
  usedIn: (on: boolean) => ReactNode;
  envOnly: readonly EnvOnly[];
}

const ADDONS: readonly Addon[] = [
  {
    id: 'prism',
    title: 'Prism AI gateway',
    flag: 'RELAY_AI_GATEWAY',
    on: aiGatewayEnabled,
    needs: (
      <>
        The production profile, <code>AI_PROVIDER=prism</code> on the worker and the gateway's admin
        API. Gateway keys also need <code>RELAY_PROVIDER_CONNECTIONS</code>.
      </>
    ),
    // Connections, budgets, routes and keys already have their api behind Admin > AI.
    usedIn: (on) =>
      on ? (
        <Link to="/settings/admin/$page" params={{ page: 'ai' }}>
          Manage in Admin &gt; AI
        </Link>
      ) : (
        <>
          Admin &gt; AI. Turn on <code>RELAY_AI_GATEWAY</code> on the api and worker to use it.
        </>
      ),
    envOnly: [
      { name: 'AI_GATEWAY_ADMIN_URL', why: "Where the api reaches the gateway's admin API." },
      {
        name: 'AI_GATEWAY_ADMIN_TOKEN',
        why: 'The credential for that admin API; a secret, so it is never shown.',
      },
      { name: 'AI_GATEWAY_TIMEOUT_MS', why: 'How long the api waits for the admin API.' },
      {
        name: 'AI_GATEWAY_TRUSTED_LOCAL_ADMIN_ORIGIN',
        why: 'One plain-HTTP admin origin trusted besides HTTPS and loopback.',
      },
      {
        name: 'RELAY_BYOK_GATEWAY_URL',
        why: "The gateway base for add-ons on the member's own model key (RELAY_BYOK).",
      },
      {
        name: 'RELAY_BYOK_GATEWAY_KEY',
        why: 'The gateway key for those calls; a secret, so it is never shown.',
      },
      {
        name: 'PRISM_BYOK_ALLOWLIST',
        why: 'Set on the gateway: the models a member may call with their own key.',
      },
    ],
  },
  {
    id: 'compiler',
    title: 'NL workflow compiler',
    flag: 'NL_COMPILER_ENABLED',
    on: nlCompilerEnabled,
    needs: (
      <>
        The production profile and a model: <code>AI_MODEL</code> with its API key on the api, or
        recorded answers with <code>NL_COMPILER_AI=recorded</code>, <code>AI_MODEL</code> and{' '}
        <code>NL_COMPILER_RECORDINGS_FILE</code>.
      </>
    ),
    usedIn: () => (
      <ul className="m-0 grid gap-1 pl-5">
        <li>
          <Link to="/describe">Start from plain English</Link>
        </li>
        <li>
          <Link to="/workflows">Describe it in the builder's workflows</Link>
        </li>
      </ul>
    ),
    envOnly: [
      {
        name: 'NL_COMPILER_ENABLED',
        why: 'Read when the api starts, which checks the model settings it needs.',
      },
      { name: 'NL_COMPILER_AI', why: 'Direct model calls, or recorded answers for the demo.' },
      {
        name: 'NL_COMPILER_RECORDINGS_FILE',
        why: 'The recorded answers file; required with NL_COMPILER_AI=recorded.',
      },
      {
        name: 'NL_COMPILER_QUESTIONS',
        why: 'Clarifying questions change the prompt, so they wait for an eval run.',
      },
    ],
  },
  {
    id: 'trustdesk',
    title: 'TrustDesk support triage',
    flag: 'RELAY_SUPPORT_DESK',
    on: supportDeskEnabled,
    needs: (
      <>
        The production profile and the <code>wf_trustdesk_triage</code> workflow, whose AI steps use
        the model the worker is set up with.
      </>
    ),
    usedIn: () => <Link to="/showcases/support">Open the Support desk</Link>,
    envOnly: [
      {
        name: 'RELAY_SUPPORT_DESK',
        why: 'Read when the api starts, which serves the desk routes only with it on.',
      },
      {
        name: 'RELAY_DEMO_WORKFLOWS',
        why: 'The hosted trial lists the workflows a visitor may start, including support triage.',
      },
    ],
  },
];

function sourceLabel(boot: FlagsResponse, flag: FlagName): string {
  const entry = boot.flags.find(({ name }) => name === flag);
  if (entry === undefined) return 'Not reported';
  return entry.source === 'env' ? 'Environment variable' : 'Profile default';
}

function AddonCard({ addon, boot }: { addon: Addon; boot: FlagsResponse }): JSX.Element {
  const on = addon.on(boot);
  return (
    <Panel titleId={`addon-${addon.id}`} title={addon.title}>
      <dl className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        <dt className="text-fg-subtle">Status</dt>
        <dd className="m-0">{on ? 'On' : 'Off'}</dd>
        <dt className="text-fg-subtle">Source</dt>
        <dd className="m-0">
          {sourceLabel(boot, addon.flag)} <code>{addon.flag}</code>
        </dd>
        <dt className="text-fg-subtle">Depends on</dt>
        <dd className="m-0">
          {boot.profile === 'production' ? '' : 'It needs the production profile. '}
          {addon.needs}
        </dd>
        <dt className="text-fg-subtle">Used in</dt>
        <dd className="m-0">{addon.usedIn(on)}</dd>
      </dl>
      <h3 className="mb-1 mt-4 text-sm font-semibold">Set on the server (read-only here)</h3>
      <ul className="m-0 grid gap-1 pl-5 text-sm">
        {addon.envOnly.map(({ name, why }) => (
          <li key={name}>
            <code>{name}</code>: {why}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/**
 * Admin > Add-ons (REQ-798): each add-on's state from the boot flags the page already read, so
 * no add-on api is asked and no setting value or secret leaves the server.
 */
export function AdminAddons({ boot }: { boot: FlagsResponse }): JSX.Element {
  return (
    <div className="grid gap-4">
      <p className="m-0 text-sm text-fg-muted">
        Optional parts of Relay. Settings marked read-only change in the deployment's environment
        and take effect after a restart.
      </p>
      {ADDONS.map((addon) => (
        <AddonCard key={addon.id} addon={addon} boot={boot} />
      ))}
    </div>
  );
}
