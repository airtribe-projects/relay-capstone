import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// REQ-486 (D-3004): the real edge Caddy with the site-root routes on. Each upstream is a stub on
// its own loopback address that answers with that address, so a response names who got the path.
// Every file the site builds must reach the site; every api route, the api.
const siteDir = fileURLToPath(new URL('../..', import.meta.url));
const repoDir = join(siteDir, '../..');
const read = (path: string): string => readFileSync(join(repoDir, path), 'utf8');
const CADDY_IMAGE =
  /^FROM (\S+)/m.exec(read('deploy/hosted-trial/edge.Dockerfile'))?.[1] ?? 'missing';
const SITE = '127.0.0.2';
const STUBS = `
:8080, :8096 {
	respond "{http.request.local.host}"
}
`;

const outDir = mkdtempSync(join(tmpdir(), 'relay-edge-site-'));
let built: string[] = [];
let edge: StartedTestContainer;

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? filesUnder(join(dir, e.name)) : [join(dir, e.name)],
  );
}

beforeAll(async () => {
  // The site as the VPS builds it: with its own origin, so og.png, robots.txt and the sitemap ship.
  process.env.RELAY_SITE_URL = 'https://relay.example.com';
  process.env.RELAY_SITE_CONSOLE_URL = 'https://relay.example.com/console/';
  const { siteConfig } = await import('../../vite.config.js');
  await build({
    ...siteConfig,
    root: siteDir,
    configFile: false,
    logLevel: 'silent',
    build: { ...siteConfig.build, outDir, emptyOutDir: true },
  });
  built = filesUnder(outDir).map((f) => `/${relative(outDir, f).split(sep).join('/')}`);
  edge = await new GenericContainer(CADDY_IMAGE)
    .withEnvironment({
      RELAY_EDGE_SITE: 'on',
      RELAY_SITE_HOST: SITE,
      RELAY_API_HOST: '127.0.0.3',
      RELAY_ACCOUNT_HOST: '127.0.0.4',
      RELAY_CHAOS_HOST: '127.0.0.5',
    })
    .withCopyContentToContainer([
      {
        content: read('deploy/hosted-trial/vps/edge-account.Caddyfile') + STUBS,
        target: '/etc/caddy/Caddyfile',
      },
      {
        content: read('deploy/hosted-trial/vps/edge-site/on.caddy'),
        target: '/etc/caddy/site/on.caddy',
      },
      {
        content: read('deploy/hosted-trial/vps/edge-site/off.caddy'),
        target: '/etc/caddy/site/off.caddy',
      },
      {
        content: read('deploy/hosted-trial/vps/edge-try/on.caddy'),
        target: '/etc/caddy/try/on.caddy',
      },
      {
        content: read('deploy/hosted-trial/vps/edge-try/off.caddy'),
        target: '/etc/caddy/try/off.caddy',
      },
    ])
    .withExposedPorts(10000)
    .withWaitStrategy(Wait.forLogMessage(/serving initial configuration/))
    .start();
}, 180_000);

afterAll(async () => {
  await edge.stop();
  rmSync(outDir, { recursive: true, force: true });
});

async function upstreamOf(path: string): Promise<string> {
  const res = await fetch(`http://${edge.getHost()}:${String(edge.getMappedPort(10000))}${path}`);
  return (await res.text()).trim();
}

const record = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? { ...v } : {};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? Array.from<unknown>(v) : []);

/**
 * One request path per api route, plus one per file suffix the site claims (`.json`, `.svg`) in
 * each path parameter that its schema lets end that way: the closest an api path gets to the
 * site's own files.
 */
function apiProbes(): string[] {
  const probes = new Set<string>();
  // Path parameter patterns by route, in OpenAPI's `{name}` form; a route the documents don't
  // describe has none, so every probe value is tried there.
  const patterns = new Map<string, Map<string, RegExp>>();
  const add = (route: string) => {
    const template = route.replace(/:(\w+)/g, '{$1}');
    for (const value of ['x', 'x.json', 'x.svg']) {
      const path = template.replace(/\{(\w+)\}/g, (_m, name: string) => {
        const pattern = patterns.get(template)?.get(name);
        return pattern === undefined || pattern.test(value) ? value : 'x';
      });
      probes.add(path);
    }
  };
  const docs = ['apps/api/openapi.json', 'apps/api/openapi.production.json'].map((file) =>
    record(record(JSON.parse(read(file)))['paths']),
  );
  for (const paths of docs)
    for (const [path, ops] of Object.entries(paths))
      for (const op of Object.values(record(ops)))
        for (const p of list(record(op)['parameters']).map(record)) {
          const pattern = record(p['schema'])['pattern'];
          if (p['in'] !== 'path' || typeof p['name'] !== 'string' || typeof pattern !== 'string')
            continue;
          const byName = patterns.get(path) ?? new Map<string, RegExp>();
          byName.set(p['name'], new RegExp(pattern));
          patterns.set(path, byName);
        }
  for (const paths of docs) for (const path of Object.keys(paths)) add(path);
  // Routes outside the OpenAPI documents (sign-in, Slack, Teams and the rest) are in this table.
  for (const m of read('apps/api/src/routes/route-scopes.ts').matchAll(
    /'(?:GET|POST|PUT|PATCH|DELETE) (\/[^' ]*)'/g,
  ))
    add(m[1] ?? '/');
  for (const path of ['/console/', '/console/assets/app.js', '/ready', '/health', '/metrics'])
    probes.add(path);
  return [...probes].filter((p) => p !== '/').sort();
}

describe('REQ-486: the edge routes the site root by what the site builds', () => {
  it('REQ-486: every file the site builds, and the root, reaches the site', async () => {
    expect(built).toEqual(
      expect.arrayContaining(['/index.html', '/og.png', '/robots.txt', '/sitemap.xml']),
    );
    const misrouted: string[] = [];
    for (const path of ['/', ...built]) if ((await upstreamOf(path)) !== SITE) misrouted.push(path);
    expect(misrouted).toEqual([]);
  });

  it('REQ-486: no api route, with any id its schema allows, reaches the site', async () => {
    const probes = apiProbes();
    expect(probes).toEqual(
      expect.arrayContaining(['/templates/x', '/demo/runs/x.json', '/demo/visitors']),
    );
    const shadowed: string[] = [];
    for (const path of probes) if ((await upstreamOf(path)) === SITE) shadowed.push(path);
    expect(shadowed).toEqual([]);
  });
});
