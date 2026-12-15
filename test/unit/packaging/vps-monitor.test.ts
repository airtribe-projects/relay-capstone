import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// REQ-800 (D-3330): monitoring on the hosted trial's shared VPS.
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8');
const record = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? { ...v } : {};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? Array.from<unknown>(v) : []);

const DIR = 'deploy/hosted-trial/vps/monitor';
const MONITOR = `${DIR}/compose.yaml`;
const LOG_LABELS = 'com.docker.compose.project,com.docker.compose.service';

function services(
  files: readonly string[],
  env: Record<string, string>,
  profile?: string,
): Record<string, unknown> {
  const out = spawnSync(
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
      env: { PATH: process.env['PATH'], HOME: process.env['HOME'], ...env },
    },
  );
  if (out.status !== 0) throw new Error(out.stderr);
  return record(record(JSON.parse(out.stdout))['services']);
}

const bytes = (limit: unknown): number => {
  const n = Number(limit);
  if (!Number.isNaN(n)) return n;
  const m = /^(\d+)([KMG])$/i.exec(String(limit));
  if (m === null) throw new Error(`can't read memory limit ${String(limit)}`);
  return Number(m[1]) * 1024 ** ' KMG'.indexOf(String(m[2]).toUpperCase());
};

describe('REQ-800: the monitoring stack stays small and shut', () => {
  const svc = services([MONITOR], { GRAFANA_ADMIN_PASSWORD: 'x'.repeat(48) });
  const limits = (name: string) =>
    record(record(record(record(svc[name])['deploy'])['resources'])['limits']);

  it('REQ-800: runs Prometheus, Loki, Alloy and Grafana, each under a memory cap, under 1 GB together', () => {
    expect(Object.keys(svc).sort()).toEqual(['alloy', 'grafana', 'loki', 'prometheus']);
    let total = 0;
    for (const name of Object.keys(svc)) {
      const memory = bytes(limits(name)['memory']);
      expect(memory, name).toBeGreaterThan(0);
      expect(String(record(record(svc[name])['environment'])['GOMEMLIMIT']), name).toMatch(
        /^\d+MiB$/,
      );
      total += memory;
    }
    expect(total).toBeLessThanOrEqual(1024 ** 3);
  });

  it('REQ-800: keeps metrics 7 days and logs 3 days', () => {
    const prom = list(record(svc['prometheus'])['command']).map(String);
    expect(prom).toContain('--storage.tsdb.retention.time=7d');
    expect(prom).toContain('--storage.tsdb.retention.size=1GB');
    expect(list(record(svc['loki'])['command']).map(String)).toContain('-store.retention=72h');
  });

  it('REQ-800: nothing mounts the Docker socket, and Alloy reads the log files read-only', () => {
    for (const [name, s] of Object.entries(svc)) {
      for (const v of list(record(s)['volumes'])) {
        expect(String(record(v)['source']), name).not.toMatch(/docker\.sock/);
      }
    }
    const logs = list(record(svc['alloy'])['volumes'])
      .map(record)
      .find((v) => v['target'] === '/var/lib/docker/containers');
    expect(logs?.['read_only']).toBe(true);
  });

  it('REQ-800: only Grafana publishes a port, on loopback', () => {
    for (const [name, s] of Object.entries(svc)) {
      const ports = list(record(s)['ports']).map(record);
      if (name !== 'grafana') {
        expect(ports, name).toEqual([]);
        continue;
      }
      expect(ports).toHaveLength(1);
      expect(ports[0]?.['host_ip']).toBe('127.0.0.1');
    }
  });

  it('REQ-800: Grafana asks for its own login and refuses to start without a password', () => {
    const grafana = record(svc['grafana']);
    const env = record(grafana['environment']);
    expect(env['GF_AUTH_ANONYMOUS_ENABLED']).toBe('false');
    expect(env['GF_USERS_ALLOW_SIGN_UP']).toBe('false');
    expect(env['GF_SECURITY_COOKIE_SECURE']).toBe('true');
    expect(env['GF_SERVER_SERVE_FROM_SUB_PATH']).toBe('true');
    expect(env['GF_METRICS_ENABLED']).toBe('false');
    expect(list(grafana['entrypoint']).join(' ')).toMatch(/GF_SECURITY_ADMIN_PASSWORD.*exit 1/);
    const empty = services([MONITOR], {});
    expect(record(record(empty['grafana'])['environment'])['GF_SECURITY_ADMIN_PASSWORD']).toBe('');
  });

  it('REQ-800: every service drops its capabilities and can’t gain privileges', () => {
    for (const [name, s] of Object.entries(svc)) {
      expect(record(s)['cap_drop'], name).toEqual(['ALL']);
      expect(record(s)['security_opt'], name).toEqual(['no-new-privileges:true']);
    }
    expect(record(svc['alloy'])['cap_add']).toEqual(['DAC_OVERRIDE']);
  });

  it('REQ-800: Prometheus joins both Relay stacks’ networks, named by the env file', () => {
    const nets = record(record(svc['prometheus'])['networks']);
    expect(Object.keys(nets).sort()).toEqual(['default', 'multi', 'trial']);
    const out = spawnSync('docker', ['compose', '-f', MONITOR, 'config', '--format', 'json'], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: {
        PATH: process.env['PATH'],
        HOME: process.env['HOME'],
        RELAY_MONITOR_TRIAL_NETWORK: 'a_default',
        RELAY_MONITOR_MULTI_NETWORK: 'b_default',
      },
    });
    const networks = record(record(JSON.parse(out.stdout))['networks']);
    expect(record(networks['trial'])).toMatchObject({ name: 'a_default', external: true });
    expect(record(networks['multi'])).toMatchObject({ name: 'b_default', external: true });
  });
});

describe('REQ-800: Grafana through the trial’s edge', () => {
  it('REQ-800: the org edge mounts the monitor snippets and keeps the route off unless asked', () => {
    const env = {
      RELAY_DEMO_TOKEN: 'x'.repeat(43),
      RELAY_CHAOS_TOKEN: 'c'.repeat(40),
      CHAOS_GATE_TOKEN: 'g'.repeat(40),
      RELAY_DEMO_SECRETS_KEK: Buffer.alloc(32, 7).toString('base64'),
      RELAY_DEMO_GITHUB_TOKEN: 'h'.repeat(40),
      RELAY_VPS_POSTGRES_PASSWORD: 'p'.repeat(64),
      RELAY_VPS_ORG_NETWORK: 'relay-trial-org',
    };
    const files = [
      'compose.yaml',
      'compose.demo.yaml',
      'deploy/hosted-trial/vps/compose.vps.yaml',
      'deploy/hosted-trial/vps/compose.vps-org.yaml',
    ];
    const edge = (extra: Record<string, string>) =>
      record(services(files, { ...env, ...extra }, 'demo')['demo-edge']);
    expect(record(edge({})['environment'])['RELAY_EDGE_MONITOR']).toBe('off');
    expect(record(edge({ RELAY_VPS_MONITOR: 'on' })['environment'])['RELAY_EDGE_MONITOR']).toBe(
      'on',
    );
    const mount = list(edge({})['volumes'])
      .map(record)
      .find((v) => v['target'] === '/etc/caddy/monitor');
    expect(mount?.['source']).toBe(join(repoRoot, 'deploy/hosted-trial/vps/edge-monitor'));
    expect(mount?.['read_only']).toBe(true);
    expect(read('deploy/hosted-trial/vps/edge-account.Caddyfile')).toContain(
      'import /etc/caddy/monitor/{$RELAY_EDGE_MONITOR:off}.caddy*',
    );
  });

  it('REQ-800: Grafana joins the trial’s network under the name the edge asks for', () => {
    const svc = services([MONITOR], { GRAFANA_ADMIN_PASSWORD: 'x'.repeat(48) });
    const nets = record(record(svc['grafana'])['networks']);
    expect(record(nets['trial'])['aliases']).toEqual(['relay-monitor-grafana']);
    expect(read('deploy/hosted-trial/vps/edge-monitor/on.caddy')).toContain(
      'reverse_proxy {$RELAY_MONITOR_HOST:relay-monitor-grafana}:3000',
    );
  });
});

describe('REQ-800: what Prometheus and Alloy read', () => {
  it('REQ-800: scrapes each stack’s api and workers by container name, under the profile’s job names', () => {
    const prom = record(parse(read(`${DIR}/prometheus.yml`)));
    const jobs = list(prom['scrape_configs']).map(record);
    const targets = (job: string) =>
      list(jobs.find((j) => j['job_name'] === job)?.['static_configs'])
        .map(record)
        .flatMap((c) =>
          list(c['targets']).map((t) => `${String(record(c['labels'])['stack'])} ${String(t)}`),
        );
    expect(targets('relay-api')).toEqual([
      'trial relay-trial-api-1:9465',
      'multi relay-multi-api-1:9465',
    ]);
    expect(targets('relay-worker')).toEqual([
      'trial relay-trial-worker-1:9464',
      'trial relay-trial-worker-2:9464',
      'multi relay-multi-worker-1:9464',
    ]);
    // The profile's rules and dashboard select on these job names.
    const rules = read('ops/observability/prometheus/rules/relay-slo.rules.yml');
    expect(rules).toContain('job="relay-api"');
  });

  it('REQ-800: Alloy keeps only the Relay stacks’ lines and never asks Docker', () => {
    const alloy = read(`${DIR}/config.alloy`);
    expect(alloy).not.toMatch(/docker\.sock|discovery\.docker|loki\.source\.docker/);
    expect(alloy).toContain('/var/lib/docker/containers/*/*-json.log');
    expect(alloy).toMatch(
      /selector\s*=\s*"\{project!~\\"relay-trial\|relay-multi\\"\}"\s*\n\s*action\s*=\s*"drop"/,
    );
  });

  const TRIAL_ENV = {
    RELAY_DEMO_TOKEN: 'x'.repeat(43),
    RELAY_CHAOS_TOKEN: 'c'.repeat(40),
    CHAOS_GATE_TOKEN: 'g'.repeat(40),
    RELAY_DEMO_SECRETS_KEK: Buffer.alloc(32, 7).toString('base64'),
    RELAY_DEMO_GITHUB_TOKEN: 'h'.repeat(40),
    RELAY_VPS_POSTGRES_PASSWORD: 'p'.repeat(64),
  };
  const MULTI_ENV = {
    RELAY_SECRETS_KEK: Buffer.alloc(32, 7).toString('base64'),
    RELAY_SMTP_URL: 'smtps://mailer@smtp.example.com:465',
    RELAY_EMAIL_CHANNEL_CREDENTIAL: 'smtp-password',
    RELAY_EMAIL_FROM: 'Relay <relay@example.com>',
    RELAY_SSRF_DENY: '203.0.113.9',
    RELAY_DEMO_ACCOUNT_EMAIL: 'demo@trial.example',
    RELAY_CHAOS_TOKEN: 'c'.repeat(40),
    RELAY_DEMO_GITHUB_TOKEN: 'h'.repeat(40),
    RELAY_DEMO_LEDGER_DB_PASSWORD: '0f'.repeat(16),
    RELAY_TRIAL_IMAGES: 'ghcr.io/geopjinfo/relay-trial',
    RELAY_TRIAL_TAG: 'sha-0123abc',
  };
  const logLabels = (s: unknown) => record(record(record(s)['logging'])['options'])['labels'];

  it('REQ-800: the trial’s long-running services log their compose project and service', () => {
    const svc = services(
      ['compose.yaml', 'compose.demo.yaml', 'deploy/hosted-trial/vps/compose.vps.yaml'],
      TRIAL_ENV,
      'demo',
    );
    for (const name of ['api', 'worker', 'chaos', 'demo-edge', 'postgres']) {
      expect(logLabels(svc[name]), name).toBe(LOG_LABELS);
      // The rotation the base file sets stays.
      expect(record(record(record(svc[name])['logging'])['options'])['max-size'], name).toBe('10m');
    }
  });

  it('REQ-800: so do the multi stack’s', () => {
    const svc = services(
      [
        'compose.yaml',
        'compose.multi.yaml',
        'deploy/hosted-trial/compose.trial-org.yaml',
        'deploy/hosted-trial/vps/compose.vps-org-stack.yaml',
      ],
      MULTI_ENV,
    );
    for (const name of ['api', 'worker', 'postgres', 'trial-chaos']) {
      expect(logLabels(svc[name]), name).toBe(LOG_LABELS);
    }
  });
});

describe('REQ-800: monitor.sh', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'relay-monitor-'));
  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });
  // A docker that answers compose ps with nothing, so the memory check runs as on a first start.
  writeFileSync(join(tmp, 'docker'), '#!/bin/sh\necho "docker $*" >>"$DOCKER_LOG"\nexit 0\n');
  chmodSync(join(tmp, 'docker'), 0o755);

  const run = (envFile: string, minMb: string) =>
    spawnSync('bash', [`${DIR}/monitor.sh`, 'up'], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: {
        PATH: `${tmp}:${process.env['PATH'] ?? ''}`,
        HOME: tmp,
        RELAY_MONITOR_ENV: envFile,
        RELAY_MONITOR_MIN_AVAILABLE_MB: minMb,
        DOCKER_LOG: join(tmp, 'docker.log'),
      },
    });

  const setUrl = (envFile: string, url: string) => {
    writeFileSync(
      envFile,
      readFileSync(envFile, 'utf8').replace(/^RELAY_MONITOR_URL=.*$/m, `RELAY_MONITOR_URL=${url}`),
    );
  };

  it('REQ-800: makes the Grafana password once, in a mode 600 file outside the checkout', () => {
    const envFile = join(tmp, 'cfg', 'monitor.env');
    // The first run makes the file, then stops: the URL is the operator's to fill in.
    const first = run(envFile, '0');
    expect(first.status).toBe(1);
    expect(first.stderr).toMatch(/set RELAY_MONITOR_URL/);
    expect(statSync(envFile).mode & 0o777).toBe(0o600);
    const made = readFileSync(envFile, 'utf8');
    expect(made).toMatch(/^GRAFANA_ADMIN_PASSWORD=[0-9a-f]{48}$/m);
    expect(made).toMatch(/^RELAY_MONITOR_URL=$/m);
    setUrl(envFile, 'https://trial.example.com/grafana/');
    const kept = readFileSync(envFile, 'utf8');
    expect(run(envFile, '0').status).toBe(0);
    expect(readFileSync(envFile, 'utf8')).toBe(kept);
    expect(readFileSync(join(tmp, 'docker.log'), 'utf8')).toContain(
      'compose -p relay-monitor -f deploy/hosted-trial/vps/monitor/compose.yaml',
    );
  });

  it('REQ-800: won’t start until RELAY_MONITOR_URL is the trial’s /grafana/ address', () => {
    const envFile = join(tmp, 'url', 'monitor.env');
    run(envFile, '0');
    for (const url of ['https://trial.example.com/', 'https://trial.example.com/grafana', 'x']) {
      setUrl(envFile, url);
      const out = run(envFile, '0');
      expect(out.status, url).toBe(1);
      expect(out.stderr, url).toMatch(/set RELAY_MONITOR_URL/);
    }
  });

  it('REQ-800: won’t start when the host has too little memory free', () => {
    const envFile = join(tmp, 'low', 'monitor.env');
    run(envFile, '0');
    setUrl(envFile, 'https://trial.example.com/grafana/');
    const out = run(envFile, '99999999');
    expect(out.status).toBe(1);
    expect(out.stderr).toMatch(/MB available, under 99999999 MB; not starting/);
  });

  it('REQ-800: refuses an env file path that isn’t absolute', () => {
    const out = run('relative/monitor.env', '0');
    expect(out.status).toBe(1);
    expect(out.stderr).toMatch(/absolute path/);
  });
});
