import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

// REQ-486: the landing page at the hosted trial's own root, beside the console and the api.
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const record = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? { ...v } : {};
const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8');

const VPS_ENV = {
  RELAY_DEMO_TOKEN: 'x'.repeat(43),
  RELAY_CHAOS_TOKEN: 'c'.repeat(40),
  CHAOS_GATE_TOKEN: 'g'.repeat(40),
  RELAY_DEMO_SECRETS_KEK: Buffer.alloc(32, 7).toString('base64'),
  RELAY_DEMO_GITHUB_TOKEN: 'h'.repeat(40),
  RELAY_VPS_POSTGRES_PASSWORD: 'p'.repeat(64),
  RELAY_VPS_ORG_NETWORK: 'relay-trial-org',
};
const ORG_FILES = [
  'compose.yaml',
  'compose.demo.yaml',
  'deploy/hosted-trial/vps/compose.vps.yaml',
  'deploy/hosted-trial/vps/compose.vps-org.yaml',
];

function edgeOf(files: readonly string[]): Record<string, unknown> {
  const out = spawnSync(
    'docker',
    [
      'compose',
      ...files.flatMap((f) => ['-f', f]),
      '--profile',
      'demo',
      '--profile',
      'site',
      'config',
      '--format',
      'json',
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ...VPS_ENV },
    },
  );
  if (out.status !== 0) throw new Error(out.stderr);
  return record(record(record(JSON.parse(out.stdout)).services)['demo-edge']);
}

const routedPaths = (): string[] => {
  const line = read('deploy/hosted-trial/vps/edge-site/on.caddy')
    .split('\n')
    .find((l) => l.startsWith('@site path '));
  return (line ?? '').slice('@site path '.length).trim().split(/\s+/);
};

describe('REQ-486: the edge serves the landing page at the root only when asked', () => {
  it('REQ-486: the account edge imports the site routes, off unless RELAY_EDGE_SITE is on', () => {
    const caddy = read('deploy/hosted-trial/vps/edge-account.Caddyfile');
    expect(caddy).toContain('import /etc/caddy/site/{$RELAY_EDGE_SITE:off}.caddy');
    // Before the trial's /demo/* routes and the api's catch-all, so the page's own files win.
    expect(caddy.indexOf('import /etc/caddy/site/')).toBeLessThan(
      caddy.indexOf('import /etc/caddy/try/'),
    );
    expect(caddy.indexOf('import /etc/caddy/site/')).toBeLessThan(caddy.indexOf('handle {'));
    // The off file is comments only, so importing it adds no route.
    const offDirectives = read('deploy/hosted-trial/vps/edge-site/off.caddy')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l !== '' && !l.startsWith('#'));
    expect(offDirectives).toEqual([]);
    const edge = edgeOf(ORG_FILES);
    expect(JSON.stringify(edge['volumes'])).toContain('/etc/caddy/site');
    expect(record(edge['environment'])['RELAY_EDGE_SITE']).toBeUndefined();
  });

  it('REQ-486: the site-root file turns the routes on and points them at the site service', () => {
    const edge = edgeOf([...ORG_FILES, 'deploy/hosted-trial/vps/compose.vps-site-root.yaml']);
    expect(record(edge['environment'])).toMatchObject({
      RELAY_EDGE_SITE: 'on',
      RELAY_SITE_HOST: 'site',
      RELAY_ACCOUNT_HOST: 'relay-org-api',
    });
    expect(Object.keys(record(edge['depends_on']))).toContain('site');
  });

  it("REQ-486: the routes cover every page and folder the site builds, and none of the api's", () => {
    const paths = routedPaths();
    for (const page of ['/', '/index.html', '/demo.html', '/templates.html']) {
      expect(paths).toContain(page);
    }
    // The old proof page still reaches the site, whose Caddyfile sends it home (D-3163).
    expect(paths).toContain('/proof.html');
    for (const page of ['/terms.html', '/privacy.html', '/acceptable-use.html']) {
      expect(paths).toContain(page);
    }
    for (const dir of readdirSync(join(repoRoot, 'apps/site/public'))) {
      expect(
        paths.some((p) => p.startsWith(`/${dir}/`)),
        dir,
      ).toBe(true);
    }
    // Only file names the api has no route for: the console stays at /console/, the api's
    // /templates/{id} and /demo/* stay with the api.
    for (const p of paths) {
      expect(p).not.toMatch(/^\/(console|auth|me|api|ready|health|metrics)\b/);
      if (p.startsWith('/templates/')) expect(p).toBe('/templates/*.svg');
      if (p.startsWith('/demo/')) expect(p).toBe('/demo/*.json');
    }
  });
});

describe('REQ-486: deploy.sh turns the site-root file on', () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-trial-site-'));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(
    join(dir, 'docker'),
    [
      '#!/usr/bin/env bash',
      'if [ "$2" = version ]; then echo 2.29.1; exit 0; fi',
      `echo "$*" >> "${dir}/docker.log"`,
    ].join('\n'),
  );
  chmodSync(join(dir, 'docker'), 0o755);
  const run = (envFile: string) =>
    execFileSync('bash', ['deploy/hosted-trial/vps/deploy.sh', 'down'], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: { PATH: `${dir}:${String(process.env.PATH)}`, HOME: dir, RELAY_VPS_ENV: envFile },
    });
  const envFile = join(dir, 'trial.env');
  run(envFile);
  const made = readFileSync(envFile, 'utf8');
  const withLines = (name: string, lines: string): string => {
    const file = join(dir, name);
    writeFileSync(file, `${made}${lines}`, { mode: 0o600 });
    return file;
  };

  it('REQ-486: a new env file names the switch, empty, and leaves the file out', () => {
    expect(made).toMatch(/^RELAY_VPS_SITE_AT_ROOT=$/m);
    rmSync(join(dir, 'docker.log'), { force: true });
    run(envFile);
    expect(read('deploy/hosted-trial/vps/deploy.sh')).toContain('compose.vps-site-root.yaml');
    expect(readFileSync(join(dir, 'docker.log'), 'utf8')).not.toContain('site-root');
  });

  it('REQ-486: with the page and the demo org, the site-root file and the site profile load', () => {
    rmSync(join(dir, 'docker.log'), { force: true });
    run(
      withLines(
        'on.env',
        'RELAY_VPS_ORG_NETWORK=relay-trial-org\nRELAY_VPS_SITE_URL=https://trial.example.com\nRELAY_VPS_SITE_AT_ROOT=true\n',
      ),
    );
    const log = readFileSync(join(dir, 'docker.log'), 'utf8');
    expect(log).toContain('-f deploy/hosted-trial/vps/compose.vps-site-root.yaml');
    expect(log).toContain('--profile site');
  });

  it('REQ-486: refuses the switch without the page, without an account, or set to anything else', () => {
    expect(() =>
      run(
        withLines(
          'nosite.env',
          'RELAY_VPS_ORG_NETWORK=relay-trial-org\nRELAY_VPS_SITE_AT_ROOT=true\n',
        ),
      ),
    ).toThrow(/needs RELAY_VPS_SITE_URL/);
    expect(() =>
      run(
        withLines(
          'noacct.env',
          'RELAY_VPS_SITE_URL=https://trial.example.com\nRELAY_VPS_SITE_AT_ROOT=true\n',
        ),
      ),
    ).toThrow(/needs RELAY_VPS_ACCOUNT or RELAY_VPS_ORG_NETWORK/);
    expect(() => run(withLines('bad.env', 'RELAY_VPS_SITE_AT_ROOT=yes\n'))).toThrow(
      /must be true or empty/,
    );
  });
});
