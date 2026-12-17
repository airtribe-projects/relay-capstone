import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { loadApiConfig } from '../../../apps/api/src/config.js';
import { loadPrismConfig } from '../../../apps/prism-lite/src/config.js';
import { loadWorkerConfig } from '../../../apps/worker/src/config.js';

// REQ-719 with REQ-416: the demo org runs its ai steps on the workspace's own provider key,
// through the gateway on the shared multi-mode stack, and the open trial can close at the edge.
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const record = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? { ...v } : {};
const strings = (o: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]));
const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8');

const GATEWAY = 'deploy/hosted-trial/vps/compose.vps-org-gateway.yaml';
const FILES = [
  'compose.yaml',
  'compose.multi.yaml',
  'deploy/hosted-trial/compose.trial-org.yaml',
  'deploy/hosted-trial/vps/compose.vps-org-stack.yaml',
  GATEWAY,
];
const GATEWAY_PASSWORD = 'Gw'.repeat(12);
const ENV = {
  RELAY_SECRETS_KEK: Buffer.alloc(32, 7).toString('base64'),
  RELAY_SMTP_URL: 'smtp://mailpit:1025',
  RELAY_SMTP_REQUIRE_TLS: 'false',
  RELAY_EMAIL_CHANNEL_CREDENTIAL: 'smtp-password',
  RELAY_EMAIL_FROM: 'Relay <relay@example.com>',
  RELAY_SSRF_DENY: '203.0.113.9',
  RELAY_DEMO_ACCOUNT_EMAIL: 'demo@trial.example',
  RELAY_CHAOS_TOKEN: 'c'.repeat(40),
  RELAY_DEMO_GITHUB_TOKEN: 'h'.repeat(40),
  RELAY_DEMO_LEDGER_DB_PASSWORD: '0f'.repeat(16),
  RELAY_TRIAL_IMAGES: 'ghcr.io/geopjinfo/relay-trial',
  RELAY_TRIAL_TAG: 'sha-0123abc',
  PRISM_GATEWAY_PASSWORD: GATEWAY_PASSWORD,
  PRISM_ADMIN_TOKEN: 'a'.repeat(64),
  PRISM_PROVIDER_KEK: Buffer.alloc(32, 9).toString('base64'),
  PRISM_PROVIDER_ALLOWLIST: JSON.stringify([
    {
      provider: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      routing: { only: ['openai'], allow_fallbacks: false, data_collection: 'deny' },
      prices: { 'openai/gpt-4.1-mini': { inputPerMillion: 400000, outputPerMillion: 1600000 } },
    },
  ]),
};

function config(files: readonly string[], env: Record<string, string>, profile?: string) {
  return spawnSync(
    'docker',
    [
      'compose',
      ...files.flatMap((f) => ['-f', f]),
      ...(profile === undefined ? [] : ['--profile', profile]),
      'config',
      '--format',
      'json',
    ],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
    },
  );
}

function services(files: readonly string[], env: Record<string, string>, profile?: string) {
  const out = config(files, env, profile);
  if (out.status !== 0) throw new Error(out.stderr);
  return record(record(JSON.parse(out.stdout)).services);
}

describe('REQ-719: the gateway on the shared stack, for the demo org on its own key', () => {
  const svc = services(FILES, ENV);
  const envOf = (name: string) => strings(record(record(svc[name])['environment']));
  const dependsOn = (name: string, on: string) =>
    record(record(record(svc[name])['depends_on'])[on])['condition'];

  it('REQ-719: the gateway serves provider connections under production, on its own login, with no host port', () => {
    const gw = record(svc['prism-lite']);
    expect(gw['image']).toBe('ghcr.io/geopjinfo/relay-trial-prism-lite:sha-0123abc');
    expect(gw['ports'] ?? []).toEqual([]);
    const env = envOf('prism-lite');
    expect(env['PRISM_DATABASE_URL']).toMatch(/^postgres:\/\/prism_gateway:/);
    expect(env['PRISM_ALPHA_URL']).toBeUndefined();
    expect(env['PRISM_UPSTREAM_API_KEY']).toBeUndefined();
    const loaded = loadPrismConfig(env);
    expect(loaded.profile).toBe('production');
    expect(loaded.providerConnections?.allowlist.map((p) => p.provider)).toEqual(['openrouter']);
    // Provider keys come only from workspaces: no demo, byok or pack key is seeded or read.
    expect(loaded.demoKey).toBeUndefined();
    expect(loaded.byok).toBeUndefined();
    // REQ-754: a call no worker labelled is nobody's on the shared stack, never ws_default's.
    expect(loaded.gateway.tenancy).toBe('multi');
    expect(envOf('prism-migrate')['PRISM_DEMO_KEY']).toBeUndefined();
    expect(dependsOn('prism-lite', 'prism-login')).toBe('service_completed_successfully');
    expect(dependsOn('prism-login', 'prism-migrate')).toBe('service_completed_successfully');
  });

  it('REQ-719: prism-migrate runs under production, so it refuses index builds that were not prebuilt', () => {
    const env = envOf('prism-migrate');
    expect(env['RELAY_PROFILE']).toBe('production');
    expect(loadPrismConfig(env).profile).toBe('production');
  });

  it("REQ-719: the gateway login's password reaches psql as a quoted variable, never the command line", () => {
    const login = record(svc['prism-login']);
    const command = JSON.stringify(login['command']);
    expect(command).not.toContain(GATEWAY_PASSWORD);
    // psql reads it from its environment, so the expanded command line never holds it either.
    expect(command).toContain('\\\\getenv pw PRISM_GATEWAY_PASSWORD');
    expect(command).not.toMatch(/-v pw=/);
    expect(command).toContain(":'pw'");
    expect(envOf('prism-login')['PRISM_GATEWAY_PASSWORD']).toBe(GATEWAY_PASSWORD);
  });

  it('REQ-719: the api turns on provider connections against the gateway, and its config accepts it', () => {
    const loaded = loadApiConfig(envOf('api'));
    expect(loaded.tenancy).toBe('multi');
    expect(envOf('api')['RELAY_PROVIDER_CONNECTIONS']).toBe('true');
    expect(envOf('api')['AI_GATEWAY_ADMIN_URL']).toBe('http://prism-lite:8090');
    expect(dependsOn('api', 'prism-lite')).toBe('service_healthy');
  });

  it("REQ-719: the worker calls the gateway, keeps unrouted steps on the mock and the demo org's on the scripted model", () => {
    const loaded = loadWorkerConfig(envOf('worker'));
    expect(loaded.ai.provider).toBe('prism');
    expect(loaded.ai.baseUrl).toBe('http://prism-lite:8090/v1');
    expect(loaded.ai.tenantMockUrl).toBe('http://mock-llm:9001/v1');
    expect(loaded.ai.orgRoutes).toEqual([
      { orgId: 'org_trial', baseUrl: 'http://trial-chaos:9212/v1' },
    ]);
    // No tenant's http step reaches the gateway.
    expect(loaded.ssrf.deny).toContain('prism-lite');
  });

  it("REQ-719: the demo org's seeds name no route until the env file sets one", () => {
    // Empty: trial-org routes nothing, so no demo run fails before Admin > AI has the route.
    expect(record(svc['trial-org'])['command']).toEqual([
      'node',
      'dist/trial-org.js',
      '--ai-route',
      '',
    ]);
    const other = services(FILES, { ...ENV, RELAY_TRIAL_AI_ROUTE: 'demo' });
    expect(record(other['trial-org'])['command']).toEqual([
      'node',
      'dist/trial-org.js',
      '--ai-route',
      'demo',
    ]);
  });

  it('REQ-719: compose refuses to start without the gateway login, admin token, wrapping key or allowlist', () => {
    for (const name of [
      'PRISM_GATEWAY_PASSWORD',
      'PRISM_ADMIN_TOKEN',
      'PRISM_PROVIDER_KEK',
      'PRISM_PROVIDER_ALLOWLIST',
    ]) {
      const out = config(FILES, { ...ENV, [name]: '' });
      expect(out.status, name).not.toBe(0);
      expect(out.stderr).toContain(name);
    }
  });
});

describe('REQ-719: the open trial can close at the edge, with the demo org on', () => {
  const VPS_FILES = [
    'compose.yaml',
    'compose.demo.yaml',
    'deploy/hosted-trial/vps/compose.vps.yaml',
    'deploy/hosted-trial/vps/compose.vps-org.yaml',
  ];
  const VPS_ENV = {
    RELAY_DEMO_TOKEN: 'x'.repeat(43),
    RELAY_CHAOS_TOKEN: 'c'.repeat(40),
    CHAOS_GATE_TOKEN: 'g'.repeat(40),
    RELAY_DEMO_SECRETS_KEK: Buffer.alloc(32, 7).toString('base64'),
    RELAY_DEMO_GITHUB_TOKEN: 'h'.repeat(40),
    RELAY_VPS_POSTGRES_PASSWORD: 'p'.repeat(64),
    RELAY_VPS_ORG_NETWORK: 'relay-trial-org',
  };
  const edge = (extra: Record<string, string> = {}) =>
    record(services(VPS_FILES, { ...VPS_ENV, ...extra }, 'demo')['demo-edge']);

  it('REQ-719: the edge imports the trial routes, on unless RELAY_VPS_TRY_ROUTES is off', () => {
    const caddy = read('deploy/hosted-trial/vps/edge-account.Caddyfile');
    expect(caddy).toContain('import /etc/caddy/try/{$RELAY_EDGE_TRY:on}.caddy');
    // Only the imported file names the trial's paths, so off leaves none behind.
    expect(caddy).not.toContain('/demo/*');
    expect(caddy).not.toContain('/chaos/*');
    const on = read('deploy/hosted-trial/vps/edge-try/on.caddy');
    expect(on).toContain('handle /demo/*');
    expect(on).toContain('handle_path /chaos/*');
    const off = read('deploy/hosted-trial/vps/edge-try/off.caddy');
    expect(off.split('\n').filter((l) => l.trim() !== '' && !l.startsWith('#'))).toEqual([]);
    const open = edge();
    expect(record(open['environment'])['RELAY_EDGE_TRY']).toBe('on');
    expect(JSON.stringify(open['volumes'])).toContain('edge-try');
    expect(record(edge({ RELAY_VPS_TRY_ROUTES: 'off' })['environment'])['RELAY_EDGE_TRY']).toBe(
      'off',
    );
  });

  it('REQ-719: the old account stack mounts the trial routes too, so its edge still starts', () => {
    const files = [
      'compose.yaml',
      'compose.demo.yaml',
      'deploy/hosted-trial/vps/compose.vps.yaml',
      'deploy/hosted-trial/vps/compose.vps-account.yaml',
    ];
    const env: Record<string, string> = { ...VPS_ENV };
    delete env['RELAY_VPS_ORG_NETWORK'];
    const svc = services(
      files,
      {
        ...env,
        PRISM_GATEWAY_PASSWORD: 'g'.repeat(32),
        PRISM_BYOK_KEY: 'b'.repeat(40),
        PRISM_BYOK_ALLOWLIST: '[]',
        RELAY_BYOK_MODELS: 'openai/gpt-4.1-mini',
        RELAY_DEMO_ACCOUNT_EMAIL: 'demo@trial.example',
      },
      'demo',
    );
    expect(JSON.stringify(record(svc['demo-edge'])['volumes'])).toContain('edge-try');
  });

  describe('deploy.sh', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-trial-try-'));
    afterAll(() => {
      rmSync(dir, { recursive: true, force: true });
    });
    writeFileSync(
      join(dir, 'docker'),
      '#!/usr/bin/env bash\nif [ "$2" = version ]; then echo 2.29.1; exit 0; fi\n',
    );
    chmodSync(join(dir, 'docker'), 0o755);
    const run = (envFile: string) =>
      execFileSync('bash', ['deploy/hosted-trial/vps/deploy.sh', 'down'], {
        cwd: repoRoot,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { PATH: `${dir}:${String(process.env.PATH)}`, HOME: dir, RELAY_VPS_ENV: envFile },
      });
    const envFile = join(dir, 'trial.env');
    run(envFile);
    const made = readFileSync(envFile, 'utf8');

    it('REQ-719: a new env file names the switch, empty, so the trial stays open', () => {
      expect(made).toMatch(/^RELAY_VPS_TRY_ROUTES=$/m);
    });

    it('REQ-719: off runs with the demo org, and anything else or no org is refused', () => {
      const write = (name: string, body: string) => {
        const path = join(dir, name);
        writeFileSync(path, body, { mode: 0o600 });
        return path;
      };
      const org = 'RELAY_VPS_ORG_NETWORK=relay-trial-org\n';
      expect(() =>
        run(
          write(
            'off.env',
            `${made.replace('RELAY_VPS_TRY_ROUTES=', 'RELAY_VPS_TRY_ROUTES=off')}${org}`,
          ),
        ),
      ).not.toThrow();
      expect(() =>
        run(
          write(
            'bad.env',
            `${made.replace('RELAY_VPS_TRY_ROUTES=', 'RELAY_VPS_TRY_ROUTES=no')}${org}`,
          ),
        ),
      ).toThrow(/must be off or empty/);
      expect(() =>
        run(write('alone.env', made.replace('RELAY_VPS_TRY_ROUTES=', 'RELAY_VPS_TRY_ROUTES=off'))),
      ).toThrow(/needs RELAY_VPS_ORG_NETWORK/);
    });
  });
});
