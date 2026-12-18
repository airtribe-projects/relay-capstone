import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// REQ-800 (D-3330, D-3332, D-3333): monitoring on the hosted trial's shared VPS.
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8');
const record = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? { ...v } : {};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? Array.from<unknown>(v) : []);

const DIR = 'deploy/hosted-trial/vps/monitor';
const MONITOR = `${DIR}/compose.yaml`;
const LOG_LABELS = 'com.docker.compose.project,com.docker.compose.service';
// What monitor.sh hands compose besides the env file.
const AUTH_ENV = {
  AUTHELIA_SESSION_SECRET: 's'.repeat(64),
  AUTHELIA_STORAGE_ENCRYPTION_KEY: 'k'.repeat(64),
  AUTHELIA_JWT_SECRET: 'j'.repeat(64),
  RELAY_MONITOR_AUTH_USERS: '/home/ops/.config/relay-trial/authelia-users.yml',
  RELAY_MONITOR_DOMAIN: 'trial.example.com',
  RELAY_MONITOR_ORIGIN: 'https://trial.example.com',
  RELAY_MONITOR_PROBES: '/home/ops/.config/relay-trial/probe-targets.json',
  RELAY_MONITOR_PGWEB_PASSWORD: 'p'.repeat(48),
};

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
  const svc = services([MONITOR], { ...AUTH_ENV, GRAFANA_ADMIN_PASSWORD: 'x'.repeat(48) });
  const limits = (name: string) =>
    record(record(record(record(svc[name])['deploy'])['resources'])['limits']);

  it('REQ-800: runs the monitoring services, each under a memory cap, 1.875 GiB at most together', () => {
    expect(Object.keys(svc).sort()).toEqual([
      'alertmanager',
      'alloy',
      'authelia',
      'blackbox',
      'grafana',
      'jaeger',
      'loki',
      'node-exporter',
      'pgweb-multi',
      'pgweb-trial',
      'postgres-exporter-multi',
      'postgres-exporter-trial',
      'prometheus',
    ]);
    let total = 0;
    for (const name of Object.keys(svc)) {
      const memory = bytes(limits(name)['memory']);
      expect(memory, name).toBeGreaterThan(0);
      expect(String(record(record(svc[name])['environment'])['GOMEMLIMIT']), name).toMatch(
        /^\d+MiB$/,
      );
      total += memory;
    }
    expect(total).toBeLessThanOrEqual(1.875 * 1024 ** 3);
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
    const empty = services([MONITOR], AUTH_ENV);
    expect(record(record(empty['grafana'])['environment'])['GF_SECURITY_ADMIN_PASSWORD']).toBe('');
  });

  it('REQ-800: every service drops its capabilities and can’t gain privileges', () => {
    for (const [name, s] of Object.entries(svc)) {
      expect(record(s)['cap_drop'], name).toEqual(['ALL']);
      expect(record(s)['security_opt'], name).toEqual(['no-new-privileges:true']);
    }
    expect(record(svc['alloy'])['cap_add']).toEqual(['DAC_OVERRIDE']);
    for (const name of [
      'prometheus',
      'loki',
      'grafana',
      'jaeger',
      'authelia',
      'alertmanager',
      'node-exporter',
      'postgres-exporter-trial',
      'postgres-exporter-multi',
      'blackbox',
      'pgweb-trial',
      'pgweb-multi',
    ])
      expect(record(svc[name])['cap_add'], name).toBeUndefined();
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
        ...AUTH_ENV,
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

  it('REQ-800: each tool joins the trial’s network under the name the edge asks for', () => {
    const svc = services([MONITOR], { ...AUTH_ENV, GRAFANA_ADMIN_PASSWORD: 'x'.repeat(48) });
    const edge = read('deploy/hosted-trial/vps/edge-monitor/on.caddy');
    for (const [name, alias, upstream] of [
      ['grafana', 'relay-monitor-grafana', '{$RELAY_MONITOR_HOST:relay-monitor-grafana}:3000'],
      [
        'prometheus',
        'relay-monitor-prometheus',
        '{$RELAY_MONITOR_PROMETHEUS_HOST:relay-monitor-prometheus}:9090',
      ],
      ['jaeger', 'relay-monitor-jaeger', '{$RELAY_MONITOR_JAEGER_HOST:relay-monitor-jaeger}:16686'],
      [
        'authelia',
        'relay-monitor-authelia',
        '{$RELAY_MONITOR_AUTH_HOST:relay-monitor-authelia}:9091',
      ],
    ] as const) {
      const nets = record(record(svc[name])['networks']);
      expect(record(nets['trial'])['aliases'], name).toEqual([alias]);
      expect(edge, name).toContain(`reverse_proxy ${upstream}`);
    }
    // Both stacks send traces to Jaeger under the same name.
    expect(record(record(record(svc['jaeger'])['networks'])['multi'])['aliases']).toEqual([
      'relay-monitor-jaeger',
    ]);
  });
});

describe('REQ-800: Authelia in front of the ops paths', () => {
  const svc = services([MONITOR], { ...AUTH_ENV, GRAFANA_ADMIN_PASSWORD: 'x'.repeat(48) });
  const config = record(parse(read(`${DIR}/authelia.yml`)));

  it('REQ-800: failed sign-ins ban the address, not the user, so nobody can lock the operator out', () => {
    expect(record(config['regulation'])['modes']).toEqual(['ip']);
  });

  it('REQ-800: every path the edge asks about needs a password and a TOTP code, and there’s no reset by mail', () => {
    expect(record(config['access_control'])).toEqual({
      default_policy: 'deny',
      rules: [{ domain: '{{ env "RELAY_MONITOR_DOMAIN" }}', policy: 'two_factor' }],
    });
    const backend = record(config['authentication_backend']);
    expect(record(backend['password_reset'])['disable']).toBe(true);
    expect(record(config['server'])['address']).toBe('tcp://:9091/authelia');
    expect(read('deploy/hosted-trial/vps/edge-monitor/on.caddy')).toContain(
      'uri /authelia/api/authz/forward-auth',
    );
  });

  it('REQ-800: its secrets come from the env, the users file is mounted read-only, and none of it is in the repo', () => {
    const authelia = record(svc['authelia']);
    const env = record(authelia['environment']);
    expect(env['AUTHELIA_SESSION_SECRET']).toBe('s'.repeat(64));
    expect(env['AUTHELIA_STORAGE_ENCRYPTION_KEY']).toBe('k'.repeat(64));
    expect(env['AUTHELIA_IDENTITY_VALIDATION_RESET_PASSWORD_JWT_SECRET']).toBe('j'.repeat(64));
    const users = list(authelia['volumes'])
      .map(record)
      .find((v) => v['target'] === '/config/users.yml');
    expect(users).toMatchObject({ source: AUTH_ENV.RELAY_MONITOR_AUTH_USERS, read_only: true });
    expect(read(`${DIR}/authelia.yml`)).not.toMatch(/secret:|encryption_key:|password:\s*['"$]/);
    // Without them Authelia's container refuses to start, but compose still reads the file, so
    // status and down work on a host whose env file predates them.
    const bare = services([MONITOR], {});
    expect(record(record(bare['authelia'])['environment'])['AUTHELIA_SESSION_SECRET']).toBe('');
    const start = list(authelia['entrypoint']).join(' ');
    for (const v of [
      'AUTHELIA_SESSION_SECRET',
      'AUTHELIA_STORAGE_ENCRYPTION_KEY',
      'AUTHELIA_IDENTITY_VALIDATION_RESET_PASSWORD_JWT_SECRET',
      'RELAY_MONITOR_DOMAIN',
    ])
      // compose prints the file's escaped $$ as it is.
      expect(start, v).toContain(`[ -n "$$${v}" ]`);
    expect(start).toMatch(/exit 1; }; exec authelia --config \/config\/configuration.yml$/);
  });

  it('REQ-800: Prometheus and Jaeger build their links under /prometheus/ and /jaeger', () => {
    expect(list(record(svc['prometheus'])['command']).map(String)).toEqual(
      expect.arrayContaining([
        '--web.external-url=https://trial.example.com/prometheus/',
        '--web.route-prefix=/',
      ]),
    );
    const jaeger = record(parse(read(`${DIR}/jaeger.yml`)));
    const ext = record(jaeger['extensions']);
    expect(record(ext['jaeger_query'])['base_path']).toBe('/jaeger');
    const memory = record(
      record(record(record(ext['jaeger_storage'])['backends'])['memstore'])['memory'],
    );
    expect(memory['max_traces']).toBe(20000);
  });

  it('REQ-800: Grafana gets Jaeger, and a log line’s otel_trace_id links to its trace', () => {
    const ds = list(record(parse(read(`${DIR}/grafana-datasources.yml`)))['datasources']).map(
      record,
    );
    expect(ds.map((d) => d['uid'])).toEqual(['relay-prometheus', 'relay-loki', 'relay-jaeger']);
    const derived = list(record(ds[1]?.['jsonData'])['derivedFields']).map(record);
    expect(derived[0]).toMatchObject({ datasourceUid: 'relay-jaeger' });
    const match = new RegExp(String(derived[0]?.['matcherRegex'])).exec(
      '{"level":30,"otel_trace_id":"4bf92f3577b34da6a3ce929d0e0e4736","msg":"x"}',
    );
    expect(match?.[1]).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
  });
});

describe('REQ-800: alerts and the host’s and databases’ numbers', () => {
  const svc = services([MONITOR], { ...AUTH_ENV, GRAFANA_ADMIN_PASSWORD: 'x'.repeat(48) });
  const prom = record(parse(read(`${DIR}/prometheus.yml`)));

  it('REQ-800: Prometheus sends alerts to Alertmanager and scrapes the exporters and it', () => {
    const am = list(record(prom['alerting'])['alertmanagers']).map(record);
    expect(list(record(list(am[0]?.['static_configs'])[0])['targets'])).toEqual([
      'alertmanager:9093',
    ]);
    const jobs = list(prom['scrape_configs']).map(record);
    const targets = (job: string) =>
      list(jobs.find((j) => j['job_name'] === job)?.['static_configs'])
        .map(record)
        .flatMap((c) =>
          list(c['targets']).map(
            (t) =>
              `${typeof record(c['labels'])['stack'] === 'string' ? String(record(c['labels'])['stack']) : '-'} ${String(t)}`,
          ),
        );
    expect(targets('node')).toEqual(['- node-exporter:9100']);
    expect(targets('postgres')).toEqual([
      'trial postgres-exporter-trial:9187',
      'multi postgres-exporter-multi:9187',
    ]);
    expect(targets('alertmanager')).toEqual(['- alertmanager:9093']);
    expect(list(prom['rule_files'])).toContain('/etc/prometheus/vps-rules/*.rules.yml');
  });

  it('REQ-800: node_exporter reads the host read-only and nothing touches the Docker socket', () => {
    const vols = list(record(svc['node-exporter'])['volumes']).map(record);
    expect(vols.map((v) => `${String(v['source'])}:${String(v['target'])}`).sort()).toEqual([
      '/:/rootfs',
      '/proc:/host/proc',
      '/sys:/host/sys',
    ]);
    for (const v of vols) expect(v['read_only'], String(v['target'])).toBe(true);
    expect(record(svc['node-exporter'])['pid']).toBeUndefined();
    expect(record(svc['node-exporter'])['network_mode']).toBeUndefined();
  });

  it('REQ-800: each postgres_exporter logs in as relay_monitor on its own stack’s network only', () => {
    for (const [stack, net] of [
      ['trial', 'trial'],
      ['multi', 'multi'],
    ] as const) {
      const e = record(svc[`postgres-exporter-${stack}`]);
      expect(record(e['environment'])).toMatchObject({
        DATA_SOURCE_URI: `relay-${stack}-postgres-1:5432/relay?sslmode=disable`,
        DATA_SOURCE_USER: 'relay_monitor',
      });
      expect(Object.keys(record(e['networks'])).sort()).toEqual(['default', net].sort());
    }
    const sql = read(`${DIR}/monitor-role.sql`);
    expect(sql).toContain('GRANT pg_monitor TO relay_monitor;');
    expect(sql).toMatch(/NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS/);
    expect(sql).toContain("PASSWORD :'pw'");
    expect(sql).not.toMatch(/GRANT (SELECT|ALL|INSERT|UPDATE|DELETE)/i);
  });

  it('REQ-800: Alertmanager starts from its script, with the password kept out of its config', () => {
    const am = record(svc['alertmanager']);
    expect(list(am['entrypoint'])).toEqual(['/bin/sh', '/etc/alertmanager/alertmanager-start.sh']);
    expect(list(am['command']).map(String)).toContain(
      '--web.external-url=https://trial.example.com/alertmanager/',
    );
    const template = read(`${DIR}/alertmanager.yml`);
    expect(template).toContain('smtp_auth_password_file: /tmp/alertmanager/smtp-password');
    expect(template).not.toMatch(/smtp_auth_password:/);
    expect(read(`${DIR}/alertmanager-start.sh`)).toMatch(
      /unset ALERT_SMTP_PASSWORD\n\nexec \/bin\/alertmanager/,
    );
    expect(record(record(record(am['networks'])['trial']))['aliases']).toEqual([
      'relay-monitor-alertmanager',
    ]);
    expect(read('deploy/hosted-trial/vps/edge-monitor/on.caddy')).toContain(
      'reverse_proxy {$RELAY_MONITOR_ALERTMANAGER_HOST:relay-monitor-alertmanager}:9093',
    );
  });

  it('REQ-800: the VPS rules alert on the disk, memory, load, exporters and databases', () => {
    const groups = list(record(parse(read(`${DIR}/prometheus-rules/vps.rules.yml`)))['groups']).map(
      record,
    );
    const rules = list(groups[0]?.['rules']).map(record);
    expect(
      rules.map((r) => `${String(r['alert'])} ${String(record(r['labels'])['severity'])}`),
    ).toEqual([
      'VpsDiskFilling ticket',
      'VpsDiskFull page',
      'VpsMemoryLow page',
      'VpsLoadHigh ticket',
      'VpsExporterDown ticket',
      'RelayDatabaseDown page',
      'RelayDatabaseConnectionsHigh ticket',
      'RelayDatabaseDeadlocks ticket',
      'VpsSiteDown page',
      'VpsCertificateExpiring ticket',
      'VpsSiteChecksMissing ticket',
    ]);
  });

  it('REQ-800: load per CPU divides by a scalar, since a label-free count matches no node_load series', () => {
    const rules = list(
      record(list(record(parse(read(`${DIR}/prometheus-rules/vps.rules.yml`)))['groups'])[0])[
        'rules'
      ],
    ).map(record);
    const panels = list(record(JSON.parse(read(`${DIR}/dashboards/vps-host.json`)))['panels'])
      .map(record)
      .flatMap((p) => list(p['targets']).map((t) => String(record(t)['expr'])));
    const load = [...rules.map((r) => String(r['expr'])), ...panels].filter((e) =>
      e.includes('node_load'),
    );
    expect(load).toHaveLength(3);
    for (const e of load)
      expect(e).toContain('/ scalar(count(node_cpu_seconds_total{mode="idle"}))');
  });

  it('REQ-800: Grafana gets the host and databases dashboard beside the Relay one', () => {
    const vols = list(record(svc['grafana'])['volumes']).map(record);
    const targets = vols.map((v) => String(v['target']));
    expect(targets).toContain('/var/lib/grafana/dashboards/relay');
    expect(targets).toContain('/var/lib/grafana/dashboards/vps');
    const dash = record(JSON.parse(read(`${DIR}/dashboards/vps-host.json`)));
    expect(dash['uid']).toBe('relay-vps-host');
    const exprs = list(dash['panels'])
      .map(record)
      .flatMap((p) => list(p['targets']).map((t) => String(record(t)['expr'])));
    expect(exprs.some((e) => e.includes('node_memory_MemAvailable_bytes'))).toBe(true);
    expect(exprs.some((e) => e.includes('pg_stat_activity_count'))).toBe(true);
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

  it('REQ-800: both stacks’ api and workers send traces to the monitoring’s Jaeger only once RELAY_VPS_TRACING is on', () => {
    const stacks = [
      {
        stack: 'trial',
        files: ['compose.yaml', 'compose.demo.yaml', 'deploy/hosted-trial/vps/compose.vps.yaml'],
        env: TRIAL_ENV,
        profile: 'demo',
      },
      {
        stack: 'multi',
        files: [
          'compose.yaml',
          'compose.multi.yaml',
          'deploy/hosted-trial/compose.trial-org.yaml',
          'deploy/hosted-trial/vps/compose.vps-org-stack.yaml',
        ],
        env: MULTI_ENV,
        profile: undefined,
      },
    ];
    for (const { stack, files, env, profile } of stacks) {
      const off = services(files, env, profile);
      const on = services(files, { ...env, RELAY_VPS_TRACING: 'true' }, profile);
      for (const name of ['api', 'worker']) {
        const e = (svc: Record<string, unknown>) => record(record(svc[name])['environment']);
        expect(e(off)['OTEL_ENABLED'], `${stack} ${name}`).toBe('false');
        expect(e(on)).toMatchObject({
          OTEL_ENABLED: 'true',
          OTEL_EXPORTER_OTLP_ENDPOINT: 'http://relay-monitor-jaeger:4318',
          OTEL_RESOURCE_ATTRIBUTES: `relay.stack=${stack}`,
        });
      }
    }
  });
});

describe('REQ-800: monitor.sh', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'relay-monitor-'));
  afterAll(() => {
    rmSync(tmp, { recursive: true, force: true });
  });
  // A docker that answers compose ps with nothing, so the memory check runs as on a first start,
  // and Authelia's hash command with a fixed password and digest.
  writeFileSync(
    join(tmp, 'docker'),
    [
      '#!/bin/sh',
      'echo "docker $*" >>"$DOCKER_LOG"',
      'case "$1 $2" in "compose -p") echo "env ALERT_SMTP_SMARTHOST=$ALERT_SMTP_SMARTHOST ALERT_SMTP_USERNAME=$ALERT_SMTP_USERNAME ALERT_EMAIL_FROM=$ALERT_EMAIL_FROM ALERT_SMTP_PASSWORD=$ALERT_SMTP_PASSWORD ALERT_SMTP_REQUIRE_TLS=$ALERT_SMTP_REQUIRE_TLS ALERT_EMAIL_TO=$ALERT_EMAIL_TO ALERT_SMTP_IMPLICIT_TLS=$ALERT_SMTP_IMPLICIT_TLS" >>"$DOCKER_LOG" ;; esac',
      'case "$*" in "ps -q --filter name=^relay-"*) echo 0123abcd ;; esac',
      'case "$*" in "exec -i "*) sed "s/^/stdin: /" >>"$DOCKER_LOG" ;; esac',
      'case "$*" in *"crypto hash generate argon2"*)',
      '  echo "Random Password: Abcdefghijklmnopqrstuvwxyz012345"',
      "  echo 'Digest: $argon2id$v=19$m=65536,t=3,p=4$c2FsdHNhbHQ$aGFzaGhhc2g' ;;",
      'esac',
      'exit 0',
      '',
    ].join('\n'),
  );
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
    expect(run(envFile, '0').status).toBe(0);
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
    for (const url of [
      'https://trial.example.com/',
      'https://trial.example.com/grafana',
      'http://trial.example.com/grafana/',
      'https://trial.example.com:8443/grafana/',
      'x',
    ]) {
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

  it('REQ-800: adds Authelia’s secrets to an older env file and makes its users file once, holding only the hash', () => {
    const dir = join(tmp, 'older');
    const envFile = join(dir, 'monitor.env');
    run(envFile, '0');
    setUrl(envFile, 'https://trial.example.com/grafana/');
    const before = readFileSync(envFile, 'utf8');
    expect(before).not.toMatch(/AUTHELIA/);
    expect(run(envFile, '0').status).toBe(0);
    const after = readFileSync(envFile, 'utf8');
    expect(after.startsWith(before)).toBe(true);
    for (const key of [
      'AUTHELIA_SESSION_SECRET',
      'AUTHELIA_STORAGE_ENCRYPTION_KEY',
      'AUTHELIA_JWT_SECRET',
    ])
      expect(after, key).toMatch(new RegExp(`^${key}=[0-9a-f]{64}$`, 'm'));
    const user = /^AUTHELIA_USER=(ops-[0-9a-f]{8})$/m.exec(after)?.[1];
    expect(user).toBeDefined();
    expect(after).toMatch(/^AUTHELIA_PASSWORD=Abcdefghijklmnopqrstuvwxyz012345$/m);
    expect(statSync(envFile).mode & 0o777).toBe(0o600);
    const users = readFileSync(join(dir, 'authelia-users.yml'), 'utf8');
    expect(users).toContain(`  ${String(user)}:`);
    expect(users).toContain('password: "$argon2id$v=19$');
    expect(users).toContain('email: "ops@trial.example.com"');
    expect(users).not.toContain('Abcdefghijklmnopqrstuvwxyz012345');
    const log = readFileSync(join(tmp, 'docker.log'), 'utf8');
    expect(log).toMatch(
      /run --rm --network none authelia\/authelia:4\.39\.28@sha256:[0-9a-f]{64} authelia crypto hash generate argon2 --memory 32768 --iterations 4 --parallelism 2 --random/,
    );
    // A running Authelia keeps the file it started with, so a new one recreates it.
    expect(log).toMatch(/compose .* up -d --wait --force-recreate authelia/);

    // A second up keeps the login as it is and recreates nothing.
    writeFileSync(join(tmp, 'docker.log'), '');
    expect(run(envFile, '0').status).toBe(0);
    expect(readFileSync(envFile, 'utf8')).toBe(after);
    expect(readFileSync(join(dir, 'authelia-users.yml'), 'utf8')).toBe(users);
    expect(readFileSync(join(tmp, 'docker.log'), 'utf8')).not.toMatch(/force-recreate|crypto hash/);
  });

  it('REQ-800: a setting added to an env file without a final newline starts on its own line', () => {
    const envFile = join(tmp, 'nonl', 'monitor.env');
    run(envFile, '0');
    setUrl(envFile, 'https://trial.example.com/grafana/');
    writeFileSync(envFile, readFileSync(envFile, 'utf8').trimEnd());
    expect(run(envFile, '0').status).toBe(0);
    const after = readFileSync(envFile, 'utf8');
    expect(after).toMatch(/^RELAY_MONITOR_MULTI_NETWORK=relay-multi_default$/m);
    expect(after).toMatch(/^AUTHELIA_SESSION_SECRET=[0-9a-f]{64}$/m);
  });

  it('REQ-800: makes the databases’ monitoring password once and sets it up on both stacks over stdin', () => {
    const dir = join(tmp, 'db');
    const envFile = join(dir, 'monitor.env');
    run(envFile, '0');
    setUrl(envFile, 'https://trial.example.com/grafana/');
    writeFileSync(join(tmp, 'docker.log'), '');
    expect(run(envFile, '0').status).toBe(0);
    const env = readFileSync(envFile, 'utf8');
    const password = /^RELAY_MONITOR_DB_PASSWORD=([0-9a-f]{48})$/m.exec(env)?.[1];
    expect(password).toBeDefined();
    expect(env).toMatch(/^ALERT_EMAIL_TO=$/m);
    const log = readFileSync(join(tmp, 'docker.log'), 'utf8');
    for (const c of ['relay-trial-postgres-1', 'relay-multi-postgres-1'])
      expect(log).toContain(`docker exec -i ${c} psql -X -q -v ON_ERROR_STOP=1 -U relay -d relay`);
    // On stdin only: never in an argument list another user could read.
    expect(log).toContain(`stdin: \\set pw ${String(password)}`);
    expect(log).toContain('stdin: GRANT pg_monitor TO relay_monitor;');
    expect(
      log.split('\n').filter((l) => l.startsWith('docker ') && l.includes(String(password))),
    ).toEqual([]);
    // D-3334: relay_browse's password goes the same way.
    const browse = /^RELAY_MONITOR_BROWSE_PASSWORD=([0-9a-f]{48})$/m.exec(env)?.[1];
    expect(browse).toBeDefined();
    expect(browse).not.toBe(password);
    expect(log).toContain(`stdin: \\set browse_pw ${String(browse)}`);
    expect(log).toContain('stdin: GRANT pg_read_all_data TO relay_browse;');
    expect(
      log.split('\n').filter((l) => l.startsWith('docker ') && l.includes(String(browse))),
    ).toEqual([]);
  });

  it('REQ-800: leaves out the pgweb of a stack whose database isn’t running, so `up` still succeeds', () => {
    const dir = join(tmp, 'skip');
    const envFile = join(dir, 'monitor.env');
    run(envFile, '0');
    setUrl(envFile, 'https://trial.example.com/grafana/');
    writeFileSync(join(tmp, 'docker.log'), '');
    const out = spawnSync('bash', [`${DIR}/monitor.sh`, 'up'], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: {
        PATH: `${tmp}:${process.env['PATH'] ?? ''}`,
        HOME: tmp,
        RELAY_MONITOR_ENV: envFile,
        RELAY_MONITOR_MIN_AVAILABLE_MB: '0',
        DOCKER_LOG: join(tmp, 'docker.log'),
        // The fake docker reports only containers named relay-*: this one isn't running.
        RELAY_MONITOR_MULTI_DB_CONTAINER: 'stopped-postgres-1',
      },
    });
    expect(out.status).toBe(0);
    expect(out.stderr).toMatch(/stopped-postgres-1 isn't running/);
    const log = readFileSync(join(tmp, 'docker.log'), 'utf8');
    expect(log).toMatch(/up -d --wait --remove-orphans --scale pgweb-multi=0$/m);
    expect(log).not.toContain('pgweb-trial=0');
    expect(readFileSync(envFile, 'utf8')).toMatch(/^RELAY_MONITOR_PGWEB_PASSWORD=[0-9a-f]{48}$/m);
  });

  it('REQ-800: writes the public addresses blackbox_exporter checks from RELAY_MONITOR_URL', () => {
    const dir = join(tmp, 'probes');
    const envFile = join(dir, 'monitor.env');
    run(envFile, '0');
    setUrl(envFile, 'https://trial.example.com/grafana/');
    expect(run(envFile, '0').status).toBe(0);
    const file = join(dir, 'probe-targets.json');
    expect(statSync(file).mode & 0o777).toBe(0o644);
    const inode = statSync(file).ino;
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual([
      {
        targets: [
          'https://trial.example.com/',
          'https://trial.example.com/console/',
          'https://trial.example.com/ready',
          'https://trial.example.com/authelia/api/health',
        ],
      },
    ]);
    // Rewritten in place: Prometheus's bind mount follows the inode, not the name.
    setUrl(envFile, 'https://demo.example.com/grafana/');
    expect(run(envFile, '0').status).toBe(0);
    expect(statSync(file).ino).toBe(inode);
    expect(readFileSync(file, 'utf8')).toContain('https://demo.example.com/ready');
  });

  it('REQ-800: Alertmanager borrows the multi stack’s mail sender unless monitor.env names one', () => {
    const dir = join(tmp, 'mail');
    const envFile = join(dir, 'monitor.env');
    run(envFile, '0');
    setUrl(envFile, 'https://trial.example.com/grafana/');
    writeFileSync(
      join(dir, 'multi.env'),
      [
        'RELAY_SMTP_URL=smtps://resend@smtp.resend.com:465',
        'RELAY_EMAIL_CHANNEL_CREDENTIAL=re_test_key',
        'RELAY_EMAIL_FROM=Relay <apps@example.com>',
        '',
      ].join('\n'),
    );
    writeFileSync(join(tmp, 'docker.log'), '');
    expect(run(envFile, '0').status).toBe(0);
    expect(readFileSync(join(tmp, 'docker.log'), 'utf8')).toContain(
      'env ALERT_SMTP_SMARTHOST=smtp.resend.com:465 ALERT_SMTP_USERNAME=resend ALERT_EMAIL_FROM=apps@example.com ALERT_SMTP_PASSWORD=re_test_key',
    );
    // Not copied into monitor.env: a rotated key needs one edit.
    expect(readFileSync(envFile, 'utf8')).not.toContain('re_test_key');

    writeFileSync(
      envFile,
      `${readFileSync(envFile, 'utf8')}ALERT_SMTP_SMARTHOST=mail.example.com:587\nALERT_SMTP_USERNAME=ops\nALERT_EMAIL_FROM=ops@example.com\nALERT_SMTP_PASSWORD=own\n`,
    );
    writeFileSync(join(tmp, 'docker.log'), '');
    expect(run(envFile, '0').status).toBe(0);
    expect(readFileSync(join(tmp, 'docker.log'), 'utf8')).toContain(
      'env ALERT_SMTP_SMARTHOST=mail.example.com:587 ALERT_SMTP_USERNAME=ops ALERT_EMAIL_FROM=ops@example.com ALERT_SMTP_PASSWORD=own',
    );
  });

  it('REQ-800: reads RELAY_SMTP_URL the way the worker does, and never mixes two senders', () => {
    const dir = join(tmp, 'mail-shapes');
    const envFile = join(dir, 'monitor.env');
    run(envFile, '0');
    setUrl(envFile, 'https://trial.example.com/grafana/');
    writeFileSync(
      join(dir, 'multi.env'),
      [
        'RELAY_SMTP_URL="smtps://postmaster%40mg.example.com@smtp.example.com"',
        "RELAY_EMAIL_CHANNEL_CREDENTIAL='key-1'",
        'RELAY_EMAIL_FROM="Relay <apps@example.com>"',
        'RELAY_SMTP_REQUIRE_TLS=false',
        '',
      ].join('\n'),
    );
    writeFileSync(
      envFile,
      `${readFileSync(envFile, 'utf8')}ALERT_EMAIL_TO=a@example.com,b@example.com\n`,
    );
    writeFileSync(join(tmp, 'docker.log'), '');
    expect(run(envFile, '0').status).toBe(0);
    // No port: smtps means 465, as in the worker. The %40 is the user name's @.
    expect(readFileSync(join(tmp, 'docker.log'), 'utf8')).toContain(
      'env ALERT_SMTP_SMARTHOST=smtp.example.com:465 ALERT_SMTP_USERNAME=postmaster@mg.example.com ALERT_EMAIL_FROM=apps@example.com ALERT_SMTP_PASSWORD=key-1 ALERT_SMTP_REQUIRE_TLS=false ALERT_EMAIL_TO=a@example.com,b@example.com',
    );

    // monitor.env naming a host takes nothing from multi.env, the key least of all.
    writeFileSync(
      envFile,
      `${readFileSync(envFile, 'utf8')}ALERT_SMTP_SMARTHOST=sink.example.com:1025\nALERT_EMAIL_FROM=ops@example.com\n`,
    );
    writeFileSync(join(tmp, 'docker.log'), '');
    expect(run(envFile, '0').status).toBe(0);
    expect(readFileSync(join(tmp, 'docker.log'), 'utf8')).toContain(
      'env ALERT_SMTP_SMARTHOST=sink.example.com:1025 ALERT_SMTP_USERNAME= ALERT_EMAIL_FROM=ops@example.com ALERT_SMTP_PASSWORD= ALERT_SMTP_REQUIRE_TLS=true',
    );
  });

  it('REQ-800: keeps an inherited smtps sender on implicit TLS whatever its port', () => {
    const dir = join(tmp, 'mail-implicit');
    const envFile = join(dir, 'monitor.env');
    run(envFile, '0');
    setUrl(envFile, 'https://trial.example.com/grafana/');
    writeFileSync(envFile, `${readFileSync(envFile, 'utf8')}ALERT_EMAIL_TO=ops@example.com\n`);
    for (const [url, implicit] of [
      ['smtps://ops@smtp.example.com:2465', 'true'],
      ['smtp://ops@smtp.example.com:2587', 'false'],
    ] as const) {
      writeFileSync(
        join(dir, 'multi.env'),
        `RELAY_SMTP_URL="${url}"\nRELAY_EMAIL_FROM=apps@example.com\n`,
      );
      writeFileSync(join(tmp, 'docker.log'), '');
      expect(run(envFile, '0').status).toBe(0);
      expect(readFileSync(join(tmp, 'docker.log'), 'utf8')).toContain(
        `ALERT_EMAIL_TO=ops@example.com ALERT_SMTP_IMPLICIT_TLS=${implicit}`,
      );
    }
    // The template only gains the setting when it's on, so port 465 keeps its own default.
    const start = read(`${DIR}/alertmanager-start.sh`);
    expect(read(`${DIR}/alertmanager.yml`)).toMatch(/^ {2}smtp_force_implicit_tls: true$/m);
    expect(start).toContain('/^ *smtp_force_implicit_tls/d');
    expect(read(`${DIR}/compose.yaml`)).toContain(
      'ALERT_SMTP_IMPLICIT_TLS: ${ALERT_SMTP_IMPLICIT_TLS:-false}',
    );
  });

  it('REQ-800: stops `up` with the reason when the alert mail settings can’t work', () => {
    const dir = join(tmp, 'mail-bad');
    const envFile = join(dir, 'monitor.env');
    run(envFile, '0');
    setUrl(envFile, 'https://trial.example.com/grafana/');
    const base = readFileSync(envFile, 'utf8');
    for (const [extra, reason] of [
      ['ALERT_EMAIL_TO=ops@example.com\n', /no sender/],
      [
        'ALERT_EMAIL_TO=ops @example.com\nALERT_SMTP_SMARTHOST=m.example.com:587\nALERT_EMAIL_FROM=a@example.com\n',
        /separated by commas/,
      ],
      [
        'ALERT_EMAIL_TO=ops@example.com\nALERT_SMTP_SMARTHOST=m.example.com\nALERT_EMAIL_FROM=a@example.com\n',
        /host:port/,
      ],
      [
        'ALERT_EMAIL_TO=ops@example.com\nALERT_SMTP_SMARTHOST=m.example.com:587\nALERT_EMAIL_FROM=a|b@example.com\n',
        /sender address/,
      ],
    ] as const) {
      writeFileSync(envFile, base + extra);
      writeFileSync(join(tmp, 'docker.log'), '');
      const out = run(envFile, '0');
      expect(out.status).toBe(1);
      expect(out.stderr).toMatch(reason);
      expect(readFileSync(join(tmp, 'docker.log'), 'utf8')).not.toContain('up -d');
    }
  });

  it('REQ-800: refuses an env file path that isn’t absolute', () => {
    const out = run('relative/monitor.env', '0');
    expect(out.status).toBe(1);
    expect(out.stderr).toMatch(/absolute path/);
  });
});

describe('REQ-800: outside checks and the read-only table browsers (D-3334)', () => {
  const svc = services([MONITOR], { ...AUTH_ENV, GRAFANA_ADMIN_PASSWORD: 'x'.repeat(48) });

  it('REQ-800: Prometheus checks the addresses monitor.sh writes, through blackbox_exporter, over https only', () => {
    const prom = record(parse(read(`${DIR}/prometheus.yml`)));
    const job = list(prom['scrape_configs'])
      .map(record)
      .find((j) => j['job_name'] === 'probe');
    expect(job?.['metrics_path']).toBe('/probe');
    expect(list(record(list(job?.['file_sd_configs'])[0])['files'])).toEqual([
      '/etc/prometheus/probes/targets.json',
    ]);
    expect(list(job?.['relabel_configs']).map(record).at(-1)?.['replacement']).toBe(
      'blackbox:9115',
    );
    const http = record(
      record(record(record(parse(read(`${DIR}/blackbox.yml`)))['modules'])['https_2xx'])['http'],
    );
    expect(http['fail_if_not_ssl']).toBe(true);
    const vols = list(record(svc['prometheus'])['volumes']).map(record);
    expect(
      vols.find((v) => v['target'] === '/etc/prometheus/probes/targets.json')?.['read_only'],
    ).toBe(true);
  });

  it('REQ-800: compose run without monitor.sh mounts no addresses and starts no pgweb without a login', () => {
    const bare = services([MONITOR], {});
    const vols = list(record(bare['prometheus'])['volumes']).map(record);
    expect(
      vols.find((v) => v['target'] === '/etc/prometheus/probes/targets.json')?.['source'],
    ).toBe('/dev/null');
    for (const name of ['pgweb-trial', 'pgweb-multi']) {
      const entry = list(record(bare[name])['entrypoint']).map(String);
      expect(entry.slice(0, 2), name).toEqual(['/bin/sh', '-c']);
      expect(entry[2], name).toMatch(
        /^\[ -n "\$\$PGWEB_AUTH_PASS" \] \|\| \{.*exit 1; \}; exec "\$\$@"$/,
      );
      expect(record(record(bare[name])['environment'])['PGWEB_AUTH_PASS'], name).toBe('');
    }
  });

  it('REQ-800: Authelia reads only its session cookie, so pgweb’s own login passes through untouched', () => {
    const authz = record(
      record(
        record(record(record(parse(read(`${DIR}/authelia.yml`)))['server'])['endpoints'])['authz'],
      )['forward-auth'],
    );
    expect(list(authz['authn_strategies']).map((s) => record(s)['name'])).toEqual([
      'CookieSession',
    ]);
  });

  it('REQ-800: relay_browse sessions that sit idle or hold a transaction open end on their own', () => {
    const sql = read(`${DIR}/monitor-role.sql`);
    expect(sql).toContain(
      "ALTER ROLE relay_browse SET idle_in_transaction_session_timeout = '1min';",
    );
    expect(sql).toContain("ALTER ROLE relay_browse SET idle_session_timeout = '10min';");
  });

  it('REQ-800: each pgweb is read-only, locked to its stack’s database as relay_browse, with no SSH tunnels', () => {
    for (const [name, prefix, db] of [
      ['pgweb-trial', 'pgweb/trial', 'relay-trial-postgres-1:5432/relay'],
      ['pgweb-multi', 'pgweb/multi', 'relay-multi-postgres-1:5432/relay'],
    ] as const) {
      const p = record(svc[name]);
      const cmd = list(p['command']).map(String);
      for (const flag of ['--readonly', '--lock-session', '--no-ssh'])
        expect(cmd, name).toContain(flag);
      expect(
        cmd.some((c) => c.startsWith('--sessions') || c.startsWith('--bookmark')),
        name,
      ).toBe(false);
      const env = record(p['environment']);
      expect(env['PGWEB_URL_PREFIX']).toBe(prefix);
      // Its own login, since it sits on a Relay stack's network, where Authelia isn't in front.
      expect(env['PGWEB_AUTH_USER']).toBe('ops');
      expect(env['PGWEB_AUTH_PASS']).toBe('p'.repeat(48));
      expect(String(env['PGWEB_DATABASE_URL'])).toMatch(
        new RegExp(
          `^postgres://relay_browse:[^@]*@${db.replaceAll('.', '\\.')}\\?sslmode=disable$`,
        ),
      );
      expect(p['ports'], name).toBeUndefined();
    }
  });

  it('REQ-800: relay_browse reads every table but holds no write grant, and its sessions are read-only', () => {
    const sql = read(`${DIR}/monitor-role.sql`);
    const browse = sql.slice(sql.indexOf('relay_browse'));
    expect(browse).toContain('GRANT pg_read_all_data TO relay_browse;');
    expect(browse).toContain('ALTER ROLE relay_browse SET default_transaction_read_only = on;');
    expect(browse).toMatch(/NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS/);
    expect(browse).not.toMatch(/pg_write_all_data|GRANT (ALL|INSERT|UPDATE|DELETE)/i);
  });

  it('REQ-800: the edge sends /pgweb/ through Authelia like the other ops paths', () => {
    const caddy = read('deploy/hosted-trial/vps/edge-monitor/on.caddy');
    expect(caddy).toMatch(/@ops path [^\n]*\/pgweb\/\*/);
    expect(caddy.indexOf('handle /pgweb/trial/*')).toBeGreaterThan(caddy.indexOf('forward_auth'));
  });
});
