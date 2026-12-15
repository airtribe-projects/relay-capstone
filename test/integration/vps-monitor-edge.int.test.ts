import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// REQ-800 (D-3330, D-3332): the trial's real edge Caddy sends the ops paths to the VPS monitoring
// only with the monitoring on, and only after Authelia's forward-auth check passes. Each upstream
// is a stub on its own loopback address that answers with that address, the path it got and the
// Remote-User and Remote-Email it was handed, so a response names who got the request. The
// Authelia stub passes a request whose cookie is authelia_session=ok and that arrives with the
// scheme and host the host's proxy sent (Authelia needs both), and redirects any other to its
// portal. Its pass sets Remote-User only.
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8');
const CADDY_IMAGE =
  /^FROM (\S+)/m.exec(read('deploy/hosted-trial/edge.Dockerfile'))?.[1] ?? 'missing';
const ACCOUNT = '127.0.0.4';
const GRAFANA = '127.0.0.6';
const AUTH = '127.0.0.7';
const PROMETHEUS = '127.0.0.8';
const JAEGER = '127.0.0.9';
const ALERTMANAGER = '127.0.0.10';
const PGWEB_TRIAL = '127.0.0.11';
const PGWEB_MULTI = '127.0.0.12';
const PORTAL = 'https://relay.example.com/authelia/';
const STUBS = `
:9091 {
	@authz path /authelia/api/authz/forward-auth
	handle @authz {
		@ok {
			header Cookie *authelia_session=ok*
			header X-Forwarded-Proto https
			header X-Forwarded-Host relay.example.com
		}
		handle @ok {
			header Remote-User admin
			respond 200
		}
		handle {
			redir ${PORTAL}?rd={http.request.header.X-Forwarded-Uri} 302
		}
	}
	respond "{http.request.local.host} {http.request.uri.path} {http.request.header.Remote-User}|{http.request.header.Remote-Email}"
}
:8080, :3000, :9090, :9093, :16686, :8081 {
	respond "{http.request.local.host} {http.request.uri.path} {http.request.header.Remote-User}|{http.request.header.Remote-Email}"
}
`;
const snippet = (dir: string, name: string) => ({
  content: read(`deploy/hosted-trial/vps/${dir}/${name}.caddy`),
  target: `/etc/caddy/${dir.replace('edge-', '')}/${name}.caddy`,
});

async function edgeWith(monitor: string, withMonitorFolder: boolean) {
  return new GenericContainer(CADDY_IMAGE)
    .withEnvironment({
      RELAY_EDGE_SITE: 'off',
      RELAY_EDGE_MONITOR: monitor,
      RELAY_API_HOST: '127.0.0.3',
      RELAY_ACCOUNT_HOST: ACCOUNT,
      RELAY_CHAOS_HOST: '127.0.0.5',
      RELAY_MONITOR_HOST: GRAFANA,
      RELAY_MONITOR_AUTH_HOST: AUTH,
      RELAY_MONITOR_PROMETHEUS_HOST: PROMETHEUS,
      RELAY_MONITOR_JAEGER_HOST: JAEGER,
      RELAY_MONITOR_ALERTMANAGER_HOST: ALERTMANAGER,
      RELAY_MONITOR_PGWEB_TRIAL_HOST: PGWEB_TRIAL,
      RELAY_MONITOR_PGWEB_MULTI_HOST: PGWEB_MULTI,
    })
    .withCopyContentToContainer([
      {
        content: read('deploy/hosted-trial/vps/edge-account.Caddyfile') + STUBS,
        target: '/etc/caddy/Caddyfile',
      },
      snippet('edge-site', 'off'),
      snippet('edge-try', 'on'),
      ...(withMonitorFolder ? [snippet('edge-monitor', 'on'), snippet('edge-monitor', 'off')] : []),
    ])
    .withExposedPorts(10000)
    .withWaitStrategy(Wait.forLogMessage(/serving initial configuration/))
    .start();
}

let on: StartedTestContainer;
let off: StartedTestContainer;
let bare: StartedTestContainer;

beforeAll(async () => {
  [on, off, bare] = await Promise.all([
    edgeWith('on', true),
    edgeWith('off', true),
    // The deprecated account stack mounts no monitor folder; its edge must still start.
    edgeWith('off', false),
  ]);
}, 180_000);

afterAll(async () => {
  await Promise.all([on, off, bare].map((c) => c.stop()));
});

async function get(edge: StartedTestContainer, path: string, headers: Record<string, string> = {}) {
  return fetch(`http://${edge.getHost()}:${String(edge.getMappedPort(10000))}${path}`, {
    redirect: 'manual',
    headers,
  });
}
// What the host's proxy adds in front of the edge.
const viaHost = { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'relay.example.com' };
const signedIn = { ...viaHost, Cookie: 'authelia_session=ok' };
const said = async (r: Response) => (await r.text()).trim().split(' ');

describe('REQ-800: the edge’s ops routes', () => {
  it('REQ-800: with no session, every ops path is sent to the Authelia portal and reaches nothing', async () => {
    for (const path of [
      '/grafana/',
      '/grafana/login',
      '/prometheus/graph',
      '/jaeger/search',
      '/alertmanager/api/v2/alerts',
      '/pgweb/trial/',
      '/pgweb/multi/api/query',
      '/docs',
      '/docs/json',
    ]) {
      const r = await get(on, path);
      expect(r.status, path).toBe(302);
      expect(r.headers.get('location'), path).toBe(`${PORTAL}?rd=${path}`);
    }
  });

  it('REQ-800: a signed-in session reaches each tool, which gets Authelia’s Remote-User and not the client’s', async () => {
    const cases: [string, string, string][] = [
      ['/grafana/login', GRAFANA, '/grafana/login'],
      ['/prometheus/graph', PROMETHEUS, '/graph'],
      ['/jaeger/search', JAEGER, '/jaeger/search'],
      ['/alertmanager/api/v2/status', ALERTMANAGER, '/api/v2/status'],
      // pgweb serves under its own prefix, so the path goes through whole.
      ['/pgweb/trial/api/info', PGWEB_TRIAL, '/pgweb/trial/api/info'],
      ['/pgweb/multi/', PGWEB_MULTI, '/pgweb/multi/'],
      ['/docs/json', ACCOUNT, '/docs/json'],
    ];
    for (const [path, host, upstreamPath] of cases) {
      const [gotHost, gotPath, users] = await said(
        await get(on, path, {
          ...signedIn,
          'Remote-User': 'mallory',
          'Remote-Email': 'mallory@example.com',
        }),
      );
      // Remote-Email isn't in Authelia's answer, so the client's copy doesn't get through either.
      expect([gotHost, gotPath, users], path).toEqual([host, upstreamPath, 'admin|']);
    }
  });

  it('REQ-800: the edge hands Authelia the scheme and host the host’s proxy sent', async () => {
    // The same session over plain http, or for another host, isn't passed.
    for (const headers of [
      { Cookie: 'authelia_session=ok', 'X-Forwarded-Host': 'relay.example.com' },
      { ...signedIn, 'X-Forwarded-Host': 'other.example.com' },
    ])
      expect((await get(on, '/grafana/', headers)).status).toBe(302);
  });

  it('REQ-800: the portal itself and the app’s own paths need no Authelia session', async () => {
    expect((await said(await get(on, '/authelia/')))[0]).toBe(AUTH);
    for (const path of [
      '/console/',
      '/grafanax',
      '/api/grafana/',
      '/ready',
      '/docsx',
      '/autheliax',
    ])
      expect((await said(await get(on, path)))[0], path).toBe(ACCOUNT);
    for (const tool of ['grafana', 'prometheus', 'jaeger', 'alertmanager']) {
      const r = await get(on, `/${tool}`);
      expect(r.status, tool).toBe(302);
      expect(r.headers.get('location'), tool).toBe(`/${tool}/`);
    }
    for (const [path, to] of [
      ['/pgweb', '/pgweb/trial/'],
      ['/pgweb/', '/pgweb/trial/'],
      ['/pgweb/trial', '/pgweb/trial/'],
      ['/pgweb/multi', '/pgweb/multi/'],
    ] as const) {
      const r = await get(on, path);
      expect(r.status, path).toBe(302);
      expect(r.headers.get('location'), path).toBe(to);
    }
  });

  it('REQ-800: with it off, or with no monitor folder, the ops paths go to the api like any path', async () => {
    for (const edge of [off, bare])
      for (const path of ['/grafana/login', '/docs', '/authelia/'])
        expect((await said(await get(edge, path)))[0], path).toBe(ACCOUNT);
  });
});
