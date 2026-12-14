import type { JSX } from 'react';
import { currentSpace, useActiveWorkspace, useMyOrgs } from '../hooks/use-org-settings.js';
import { multiTenancyEnabled, useBootFlags } from '../hooks/use-profile.js';
import { initials } from './initials.js';

function Card(props: { name: string; detail: string }): JSX.Element {
  return (
    // Hidden like the brand row above it: the switcher or the environment badge says the same.
    <div
      data-workspace-card=""
      aria-hidden="true"
      className="mx-3 mt-3 mb-1 hidden min-w-0 items-center gap-2 rounded-control border border-border px-2 py-1.5 md:flex"
    >
      <span
        data-workspace-mark=""
        className="grid size-6 shrink-0 place-items-center rounded-control border border-border-strong bg-fg font-mono text-2xs font-semibold text-bg"
      >
        {initials(props.name)}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm leading-4 font-semibold">{props.name}</span>
        <span className="block truncate text-2xs leading-3.5 text-fg-subtle">{props.detail}</span>
      </span>
    </div>
  );
}

/** "<name> workspace", unless the name already says it ("Default workspace") (D-2990). */
function workspaceCaption(name: string): string {
  return /workspace$/i.test(name.trim()) ? name : `${name} workspace`;
}

/** Multi mode: the org and workspace the header's switcher shows, from its own cached read. */
function TenantCard(): JSX.Element | null {
  const orgs = useMyOrgs();
  const active = useActiveWorkspace();
  const space = orgs.data ? currentSpace(orgs.data, active) : null;
  if (space === null) return null;
  return (
    <Card
      name={space.org.name}
      detail={space.workspace === null ? 'No workspace' : workspaceCaption(space.workspace.name)}
    />
  );
}

/**
 * The app preview's workspace card under the brand row (D-3135), md and up. It names where the
 * pages read from; switching stays in the header's menu (REQ-731), so the card is not a control.
 * Single mode has one workspace and no org, so it reads nothing and names the profile instead.
 * Screen readers skip it, as they skip the brand row: the switcher and badge already say it.
 */
export function WorkspaceCard(): JSX.Element | null {
  const boot = useBootFlags();
  if (boot === undefined) return null;
  if (multiTenancyEnabled(boot)) return <TenantCard />;
  return (
    <Card
      name="Single workspace"
      detail={boot.profile === 'production' ? 'Production profile' : 'Core profile'}
    />
  );
}
