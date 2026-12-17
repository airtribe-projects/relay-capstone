import type { JSX } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Panel } from '../components/panel.js';
import { queryKeys } from '../hooks/query-keys.js';

/**
 * The hosted VPS's ops tools (REQ-801, D-3335), on the console's own origin behind the ops
 * sign-in (REQ-800). Paths from the origin's root: the console lives under /console/.
 */
export const OPS_TOOLS: readonly { href: string; label: string; what: string }[] = [
  {
    href: '/grafana/d/relay-overview',
    label: 'Relay overview',
    what: 'SLOs, requests, queue, workers, AI and the database pool, in Grafana',
  },
  {
    href: '/grafana/d/relay-vps-host',
    label: 'VPS host and databases',
    what: 'CPU, memory, disk, each stack’s database and the public site checks',
  },
  {
    href: '/grafana/explore',
    label: 'Logs',
    what: 'Every api and worker line, searchable in Loki, with a link to its trace',
  },
  { href: '/jaeger/search', label: 'Traces', what: 'Search by service, operation or stack' },
  { href: '/prometheus/alerts', label: 'Alert rules', what: 'Every rule, and what is firing now' },
  {
    href: '/alertmanager/',
    label: 'Alerts and silences',
    what: 'What was mailed, and muting an alert for a while',
  },
  { href: '/pgweb/trial/', label: 'Trial database', what: 'Read-only table browser' },
  { href: '/pgweb/multi/', label: 'Organization database', what: 'Read-only table browser' },
  { href: '/docs', label: 'API reference', what: 'The api’s Swagger UI' },
];

/**
 * Whether this origin serves the ops sign-in: Authelia's health answers `{"status":"OK"}` only
 * where the VPS's monitoring is on. Anywhere else (another host, the dev server, monitoring off)
 * the path is the api's 404 or nothing at all, and the panel stays away.
 */
async function opsSignInServed(signal: AbortSignal): Promise<boolean> {
  let response: Response;
  try {
    response = await fetch('/authelia/api/health', { signal, credentials: 'same-origin' });
  } catch (error) {
    // Leaving the page aborts the read; that's no answer, not a missing sign-in.
    if (signal.aborted) throw error;
    // Nothing listening is the plainest "not here".
    return false;
  }
  if (!response.ok) return false;
  const type = response.headers.get('content-type') ?? '';
  if (!type.includes('application/json')) return false;
  // A body that says JSON and isn't fails the read; the panel stays hidden, as for "no".
  const body: unknown = await response.json();
  return typeof body === 'object' && body !== null && 'status' in body && body.status === 'OK';
}

export function useOpsToolsServed() {
  return useQuery({
    // The origin's, not a workspace's: under the install-wide prefix, a workspace switch keeps it,
    // and it's kept for the visit, so it's asked once.
    queryKey: [...queryKeys.operator(), 'ops-tools-served'],
    queryFn: ({ signal }) => opsSignInServed(signal),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: Number.POSITIVE_INFINITY,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

/** Links from the settings landing to the ops tools, shown only where they're served. */
export function OpsToolsPanel(): JSX.Element | null {
  const served = useOpsToolsServed();
  if (served.data !== true) return null;
  return (
    <Panel titleId="ops-tools-title" title="Ops tools">
      <p className="m-0 text-sm text-fg-muted">
        Each asks for the ops sign-in first, then opens in a new tab.
      </p>
      <ul className="m-0 grid list-none gap-2 p-0 sm:grid-cols-2 lg:grid-cols-3">
        {OPS_TOOLS.map((tool) => (
          <li key={tool.href} className="rounded-control border border-border bg-surface p-3">
            <a href={tool.href} target="_blank" rel="noreferrer" className="font-semibold">
              {tool.label}
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
            <p className="m-0 mt-1 text-sm text-fg-muted">{tool.what}</p>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
