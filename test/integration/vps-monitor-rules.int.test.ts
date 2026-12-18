import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

// REQ-800 (D-3333): the VPS's Prometheus and Alertmanager config, checked by their own tools.
// One Prometheus reads both stacks there, so the profile's rules must keep `stack` for the
// trial's quiet route and the per-stack inhibitions to match anything.
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8');
const MONITOR = 'deploy/hosted-trial/vps/monitor';
const imageOf = (name: string): string =>
  new RegExp(`image: (${name.replace('/', '\\/')}:\\S+)`).exec(
    read(`${MONITOR}/compose.yaml`),
  )?.[1] ?? 'missing';
const PROMETHEUS = imageOf('prom/prometheus');
const ALERTMANAGER = imageOf('prom/alertmanager');
const BLACKBOX = imageOf('prom/blackbox-exporter');

const work = mkdtempSync(join(tmpdir(), 'vps-rules-'));
// The tools run as nobody in their images.
chmodSync(work, 0o755);
afterAll(() => {
  rmSync(work, { recursive: true, force: true });
});

const docker = (args: readonly string[]) => spawnSync('docker', args, { encoding: 'utf8' });
const mounts = [
  '-v',
  `${join(repoRoot, 'ops/observability/prometheus/rules')}:/etc/prometheus/rules:ro`,
  '-v',
  `${join(repoRoot, MONITOR, 'prometheus-rules')}:/etc/prometheus/vps-rules:ro`,
];

const TWO_STACKS = `rule_files:
  - /etc/prometheus/rules/relay-slo.rules.yml
  - /etc/prometheus/rules/relay-alerts.rules.yml
  - /etc/prometheus/vps-rules/vps.rules.yml
evaluation_interval: 1m
tests:
  - interval: 1m
    input_series:
      - series: 'relay_lease_reclaims_total{job="relay-worker",instance="t",stack="trial"}'
        values: '0+1x40'
      - series: 'relay_lease_reclaims_total{job="relay-worker",instance="m",stack="multi"}'
        values: '0x40'
      - series: 'relay_runs_ended_total{job="relay-worker",instance="m",stack="multi",status="failed"}'
        values: '0+2x40'
      - series: 'relay_runs_ended_total{job="relay-worker",instance="m",stack="multi",status="succeeded"}'
        values: '0+1x40'
      - series: 'relay_runs_ended_total{job="relay-worker",instance="t",stack="trial",status="succeeded"}'
        values: '0+5x40'
      - series: 'up{job="node",instance="node-exporter:9100"}'
        values: '0x40'
      - series: 'probe_success{job="probe",instance="https://trial.example.com/ready"}'
        values: '1 1 0 0 0 0 0 0'
      - series: 'probe_success{job="probe",instance="https://trial.example.com/"}'
        values: '1 0 1 0 1 0 1 0'
    alert_rule_test:
      - eval_time: 12m
        alertname: RelayReclaimStorm
        exp_alerts:
          - exp_labels: { severity: page, stack: trial }
            exp_annotations:
              summary: More than 3 lease reclaims in 10 minutes
              description: 'RUNBOOK: Lease churn (reclaim storm).'
      # Multi has no cancelled-run series at all; its ratio must still exist. The trial's runs all
      # succeed, so its own share is zero rather than hidden behind multi's.
      - eval_time: 25m
        alertname: RelayRunsFailing
        exp_alerts:
          - exp_labels: { severity: ticket, stack: multi }
            exp_annotations:
              summary: Over 20% of run endings in 15 minutes were failures
              description: 'RUNBOOK: Runs failing.'
      - eval_time: 10m
        alertname: VpsExporterDown
        exp_alerts:
          - exp_labels: { severity: ticket, job: node, instance: 'node-exporter:9100' }
            exp_annotations:
              summary: node hasn't been scraped for 5 minutes.
      # Down for good pages after three minutes; flapping between answers doesn't.
      - eval_time: 4m
        alertname: VpsSiteDown
        exp_alerts: []
      - eval_time: 6m
        alertname: VpsSiteDown
        exp_alerts:
          - exp_labels: { severity: page, job: probe, instance: 'https://trial.example.com/ready' }
            exp_annotations:
              summary: https://trial.example.com/ready hasn't answered 2xx over https for 3 minutes.
              description: 'Checked from the VPS itself, through the host''s proxy. RUNBOOK: Monitoring on the VPS.'
`;

// The VPS scrapes every 30 s, and a short Prometheus restart leaves a gap; both stacks feed the
// noisy-neighbour alert, which must judge each stack's orgs against that stack's own due work.
const PER_STACK = `rule_files:
  - /etc/prometheus/rules/relay-slo.rules.yml
  - /etc/prometheus/rules/relay-alerts.rules.yml
evaluation_interval: 30s
tests:
  - interval: 30s
    input_series:
      - series: 'up{job="relay-api",instance="m",stack="multi"}'
        values: '1x139 _ _ 0x40'
      - series: 'up{job="relay-api",instance="t",stack="trial"}'
        values: '0x24'
    alert_rule_test:
      # Ten minutes of history isn't enough to page on.
      - eval_time: 10m
        alertname: RelayAvailabilityBudgetBurn
        exp_alerts: []
      - eval_time: 80m
        alertname: RelayAvailabilityBudgetBurn
        exp_alerts:
          - exp_labels: { severity: page, slo: availability, window: 1h, stack: multi }
            exp_annotations:
              summary: Availability SLO burning its 30-day budget at 14.4x over 1h
              description: 'The api is not answering its scrapes; at this rate the month''s budget is gone early. RUNBOOK: SLOs and alerts.'
  - interval: 1m
    input_series:
      # multi's a holds 90% of its stack's work, but multi claims fast: never judged by trial's p95.
      - series: 'relay_org_jobs_due{job="relay-worker",instance="m",stack="multi",org_id="a"}'
        values: '90x30'
      - series: 'relay_org_jobs_due{job="relay-worker",instance="m",stack="multi",org_id="b"}'
        values: '10x30'
      - series: 'relay_queue_wait_seconds_bucket{job="relay-worker",instance="m",stack="multi",le="10"}'
        values: '0+10x30'
      - series: 'relay_queue_wait_seconds_bucket{job="relay-worker",instance="m",stack="multi",le="60"}'
        values: '0+10x30'
      - series: 'relay_queue_wait_seconds_bucket{job="relay-worker",instance="m",stack="multi",le="+Inf"}'
        values: '0+10x30'
      - series: 'relay_org_jobs_due{job="relay-worker",instance="t",stack="trial",org_id="c"}'
        values: '30x30'
      - series: 'relay_org_jobs_due{job="relay-worker",instance="t",stack="trial",org_id="d"}'
        values: '2x30'
      - series: 'relay_queue_wait_seconds_bucket{job="relay-worker",instance="t",stack="trial",le="10"}'
        values: '0x30'
      - series: 'relay_queue_wait_seconds_bucket{job="relay-worker",instance="t",stack="trial",le="60"}'
        values: '0+10x30'
      - series: 'relay_queue_wait_seconds_bucket{job="relay-worker",instance="t",stack="trial",le="+Inf"}'
        values: '0+10x30'
    alert_rule_test:
      - eval_time: 16m
        alertname: RelayNoisyNeighbour
        exp_alerts:
          - exp_labels: { severity: ticket, stack: trial, org_id: c }
            exp_annotations:
              summary: 'Org c has 30 due jobs, over 50% of its stack''s due work or at the 10000 count cap, and queue wait p95 is over 30 s'
              description: 'Other orgs wait behind its backlog. RUNBOOK: Noisy neighbour.'
`;

describe('REQ-800: the VPS monitoring config, checked by Prometheus’s and Alertmanager’s tools', () => {
  it('REQ-800: the profile’s alerts name their stack when one Prometheus reads two', () => {
    writeFileSync(join(work, 'two-stacks.test.yml'), TWO_STACKS);
    const out = docker([
      'run',
      '--rm',
      '--entrypoint',
      'promtool',
      ...mounts,
      '-v',
      `${work}:/t:ro`,
      PROMETHEUS,
      'test',
      'rules',
      '/t/two-stacks.test.yml',
    ]);
    expect(out.stdout + out.stderr).toContain('SUCCESS');
    expect(out.status).toBe(0);
  }, 120_000);

  it('REQ-800: the SLO and noisy-neighbour alerts tolerate a 30 s scrape gap and judge each stack alone', () => {
    writeFileSync(join(work, 'per-stack.test.yml'), PER_STACK);
    const out = docker([
      'run',
      '--rm',
      '--entrypoint',
      'promtool',
      ...mounts,
      '-v',
      `${work}:/t:ro`,
      PROMETHEUS,
      'test',
      'rules',
      '/t/per-stack.test.yml',
    ]);
    expect(out.stdout + out.stderr).toContain('SUCCESS');
    expect(out.status).toBe(0);
  }, 120_000);

  it('REQ-800: promtool accepts the VPS Prometheus config with both rule folders', () => {
    const out = docker([
      'run',
      '--rm',
      '--entrypoint',
      'promtool',
      ...mounts,
      '-v',
      `${join(repoRoot, MONITOR, 'prometheus.yml')}:/etc/prometheus/prometheus.yml:ro`,
      PROMETHEUS,
      'check',
      'config',
      '/etc/prometheus/prometheus.yml',
    ]);
    expect(out.stdout + out.stderr).not.toMatch(/FAILED/);
    expect(out.status).toBe(0);
  }, 120_000);

  it('REQ-800: amtool accepts the filled-in Alertmanager config and routes the trial’s chaos alerts nowhere', () => {
    const filled = read(`${MONITOR}/alertmanager.yml`)
      .replaceAll('@@ALERT_EMAIL_TO@@', 'ops@example.com')
      .replaceAll('@@ALERT_EMAIL_FROM@@', 'apps@example.com')
      .replaceAll('@@ALERT_SMTP_SMARTHOST@@', 'smtp.example.com:465')
      .replaceAll('@@ALERT_SMTP_USERNAME@@', 'resend')
      .replaceAll('@@ALERT_SMTP_REQUIRE_TLS@@', 'true');
    writeFileSync(join(work, 'alertmanager.yml'), filled);
    writeFileSync(join(work, 'smtp-password'), 'not-a-key');
    const amtool = (...args: string[]) =>
      docker([
        'run',
        '--rm',
        '--entrypoint',
        'amtool',
        '-v',
        `${join(work, 'alertmanager.yml')}:/a/alertmanager.yml:ro`,
        '-v',
        `${join(work, 'smtp-password')}:/tmp/alertmanager/smtp-password:ro`,
        ALERTMANAGER,
        ...args,
      ]);
    const check = amtool('check-config', '/a/alertmanager.yml');
    expect(check.stdout + check.stderr).toContain('SUCCESS');
    const route = (...labels: string[]) =>
      amtool(
        'config',
        'routes',
        'test',
        '--config.file=/a/alertmanager.yml',
        ...labels,
      ).stdout.trim();
    expect(route('alertname=RelayReclaimStorm', 'severity=page', 'stack=trial')).toBe('quiet');
    expect(route('alertname=RelayRunsFailing', 'severity=ticket', 'stack=trial')).toBe('quiet');
    expect(route('alertname=RelayReclaimStorm', 'severity=page', 'stack=multi')).toBe('page');
    expect(route('alertname=RelayApiDown', 'severity=page', 'stack=trial')).toBe('page');
    expect(route('alertname=VpsDiskFilling', 'severity=ticket')).toBe('ticket');
  }, 120_000);

  it('REQ-800: blackbox_exporter accepts its config', () => {
    const out = docker([
      'run',
      '--rm',
      '-v',
      `${join(repoRoot, MONITOR, 'blackbox.yml')}:/b.yml:ro`,
      BLACKBOX,
      '--config.file=/b.yml',
      '--config.check',
    ]);
    expect(out.stdout + out.stderr).not.toMatch(/error/i);
    expect(out.status).toBe(0);
  }, 120_000);

  it('REQ-800: the start script refuses settings that can’t work instead of writing a broken config', () => {
    const start = (env: Record<string, string>) =>
      docker([
        'run',
        '--rm',
        '--entrypoint',
        '/bin/sh',
        ...Object.entries(env).flatMap(([k, v]) => ['-e', `${k}=${v}`]),
        '-v',
        `${join(repoRoot, MONITOR, 'alertmanager.yml')}:/etc/alertmanager/alertmanager.yml:ro`,
        '-v',
        `${join(repoRoot, MONITOR, 'alertmanager-start.sh')}:/s.sh:ro`,
        ALERTMANAGER,
        '/s.sh',
        '--version',
      ]);
    const noSender = start({ ALERT_EMAIL_TO: 'ops@example.com' });
    expect(noSender.status).toBe(1);
    expect(noSender.stderr).toMatch(/ALERT_SMTP_SMARTHOST and ALERT_EMAIL_FROM must be too/);
    const injected = start({
      ALERT_EMAIL_TO: 'ops@example.com',
      ALERT_EMAIL_FROM: 'a@example.com',
      ALERT_SMTP_SMARTHOST: 'smtp.example.com:465|e',
    });
    expect(injected.status).toBe(1);
    expect(injected.stderr).toMatch(/ALERT_SMTP_SMARTHOST has a character/);
    const ok = start({
      ALERT_EMAIL_TO: 'a@example.com,b@example.com',
      ALERT_EMAIL_FROM: 'a@example.com',
      ALERT_SMTP_SMARTHOST: 'smtp.example.com:465',
    });
    expect(ok.stdout + ok.stderr).toMatch(/alerts are mailed to a@example.com,b@example.com/);
    expect(ok.status).toBe(0);
  }, 120_000);
});
