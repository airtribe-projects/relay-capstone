import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// REQ-800 (D-3330): the trial's real edge Caddy sends /grafana/ to the VPS monitoring's Grafana
// only with the monitoring on. Each upstream is a stub on its own loopback address that answers
// with that address, so a response names who got the path.
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8');
const CADDY_IMAGE =
  /^FROM (\S+)/m.exec(read('deploy/hosted-trial/edge.Dockerfile'))?.[1] ?? 'missing';
const ACCOUNT = '127.0.0.4';
const GRAFANA = '127.0.0.6';
const STUBS = `
:8080, :8096, :3000 {
	respond "{http.request.local.host}"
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

async function get(edge: StartedTestContainer, path: string) {
  return fetch(`http://${edge.getHost()}:${String(edge.getMappedPort(10000))}${path}`, {
    redirect: 'manual',
  });
}

describe('REQ-800: the edge’s /grafana/ route', () => {
  it('REQ-800: with the monitoring on, /grafana/ and below reach Grafana and nothing else does', async () => {
    for (const path of ['/grafana/', '/grafana/login', '/grafana/api/health'])
      expect((await (await get(on, path)).text()).trim(), path).toBe(GRAFANA);
    for (const path of ['/console/', '/grafanax', '/api/grafana/', '/ready'])
      expect((await (await get(on, path)).text()).trim(), path).toBe(ACCOUNT);
    const bareRedirect = await get(on, '/grafana');
    expect(bareRedirect.status).toBe(302);
    expect(bareRedirect.headers.get('location')).toBe('/grafana/');
  });

  it('REQ-800: with it off, or with no monitor folder, /grafana/ goes to the api like any path', async () => {
    for (const edge of [off, bare])
      expect((await (await get(edge, '/grafana/login')).text()).trim()).toBe(ACCOUNT);
  });
});
