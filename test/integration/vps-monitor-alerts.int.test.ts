import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GenericContainer,
  Network,
  Wait,
  type StartedNetwork,
  type StartedTestContainer,
} from 'testcontainers';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// REQ-800 (D-3333): the VPS monitoring's real Alertmanager, started by its own start script from
// the repo's template, mails a page through an SMTP server with a login (Mailpit here, the multi
// stack's sender on the VPS), keeps the trial's chaos alerts quiet, and with no recipient starts
// with no mail at all.
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8');
const imageOf = (file: string, name: string): string =>
  new RegExp(`image: (${name.replace('/', '\\/')}:\\S+)`).exec(read(file))?.[1] ?? 'missing';
const MONITOR = 'deploy/hosted-trial/vps/monitor';
const ALERTMANAGER = imageOf(`${MONITOR}/compose.yaml`, 'prom/alertmanager');
const MAILPIT = imageOf('compose.yaml', 'axllent/mailpit');

let network: StartedNetwork;
let mailpit: StartedTestContainer;
let mailing: StartedTestContainer;
let quiet: StartedTestContainer;
let sink: StartedTestContainer;

const alertmanager = (env: Record<string, string>) =>
  new GenericContainer(ALERTMANAGER)
    .withNetwork(network)
    .withEntrypoint(['/bin/sh', '/etc/alertmanager/alertmanager-start.sh'])
    .withCommand(['--storage.path=/tmp/am-data', '--cluster.listen-address='])
    .withEnvironment(env)
    .withCopyContentToContainer([
      {
        content: read(`${MONITOR}/alertmanager.yml`),
        target: '/etc/alertmanager/alertmanager.yml',
      },
      {
        content: read(`${MONITOR}/alertmanager-start.sh`),
        target: '/etc/alertmanager/alertmanager-start.sh',
      },
    ])
    .withExposedPorts(9093)
    .withWaitStrategy(Wait.forLogMessage(/Listening on/))
    .start();

beforeAll(async () => {
  network = await new Network().start();
  mailpit = await new GenericContainer(MAILPIT)
    .withNetwork(network)
    .withNetworkAliases('mailpit')
    .withEnvironment({ MP_SMTP_AUTH_ACCEPT_ANY: '1', MP_SMTP_AUTH_ALLOW_INSECURE: '1' })
    .withExposedPorts(8025)
    .withWaitStrategy(Wait.forLogMessage(/accessible via/))
    .start();
  [mailing, quiet] = await Promise.all([
    alertmanager({
      ALERT_EMAIL_TO: 'ops@example.com',
      ALERT_EMAIL_FROM: 'apps@example.com',
      ALERT_SMTP_SMARTHOST: 'mailpit:1025',
      ALERT_SMTP_USERNAME: 'resend',
      ALERT_SMTP_PASSWORD: 're_not_a_real_key',
      ALERT_SMTP_REQUIRE_TLS: 'false',
    }),
    alertmanager({}),
  ]);
  // A sender with no login, as a mail sink is, and two recipients.
  sink = await alertmanager({
    ALERT_EMAIL_TO: 'first@example.com,second@example.com',
    ALERT_EMAIL_FROM: 'sink@example.com',
    ALERT_SMTP_SMARTHOST: 'mailpit:1025',
    ALERT_SMTP_REQUIRE_TLS: 'false',
  });
}, 180_000);

afterAll(async () => {
  await Promise.all([mailing, quiet, sink, mailpit].map((c) => c.stop()));
  await network.stop();
});

const url = (c: StartedTestContainer, port: number, path: string) =>
  `http://${c.getHost()}:${String(c.getMappedPort(port))}${path}`;

async function fire(c: StartedTestContainer, labels: Record<string, string>) {
  const r = await fetch(url(c, 9093, '/api/v2/alerts'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify([{ labels, annotations: { summary: 'test' } }]),
  });
  expect(r.status).toBe(200);
}

interface Mail {
  readonly Subject: string;
  readonly To: readonly string[];
  readonly From: string;
}

const field = (v: unknown, key: string): unknown =>
  typeof v === 'object' && v !== null ? Object.entries(v).find(([k]) => k === key)?.[1] : undefined;
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const address = (v: unknown): string => str(field(v, 'Address'));

async function mails(): Promise<Mail[]> {
  const r = await fetch(url(mailpit, 8025, '/api/v1/messages'));
  const body: unknown = await r.json();
  const messages = field(body, 'messages');
  return (Array.isArray(messages) ? Array.from<unknown>(messages) : []).map((m) => {
    const to = field(m, 'To');
    return {
      Subject: str(field(m, 'Subject')),
      To: (Array.isArray(to) ? Array.from<unknown>(to) : []).map(address),
      From: address(field(m, 'From')),
    };
  });
}

async function waitForMail(subject: RegExp): Promise<Mail | undefined> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    const found = (await mails()).find((m) => subject.test(m.Subject));
    if (found !== undefined) return found;
    await new Promise((r) => setTimeout(r, 1_000));
  }
  return undefined;
}

describe('REQ-800: Alertmanager on the VPS', () => {
  it('REQ-800: a page is mailed to ALERT_EMAIL_TO from ALERT_EMAIL_FROM with a subject naming it and its stack', async () => {
    await fire(mailing, { alertname: 'RelayApiDown', severity: 'page', stack: 'multi' });
    const mail = await waitForMail(/RelayApiDown/);
    expect(mail?.Subject).toBe('[Relay page] RelayApiDown multi (firing)');
    expect(mail?.To).toEqual(['ops@example.com']);
    expect(mail?.From).toBe('apps@example.com');
  }, 90_000);

  it('REQ-800: the trial’s chaos alerts aren’t mailed, the same alert from the multi stack is', async () => {
    await fire(mailing, { alertname: 'RelayReclaimStorm', severity: 'page', stack: 'trial' });
    await fire(mailing, { alertname: 'RelayRunsFailing', severity: 'ticket', stack: 'multi' });
    expect(await waitForMail(/RelayRunsFailing multi/)).toBeDefined();
    expect((await mails()).some((m) => /RelayReclaimStorm/.test(m.Subject))).toBe(false);
  }, 90_000);

  it('REQ-800: the password stays out of the config Alertmanager loaded', async () => {
    const r = await fetch(url(mailing, 9093, '/api/v2/status'));
    const text = await r.text();
    expect(text).toContain('smtp_auth_password_file');
    expect(text).not.toContain('re_not_a_real_key');
  });

  it('REQ-800: the api being down holds back that stack’s SLO pages, not the other stack’s tickets', async () => {
    await fire(mailing, { alertname: 'RelayApiDown', severity: 'page', stack: 'multi' });
    await fire(mailing, {
      alertname: 'RelayRequestErrorBudgetBurn',
      severity: 'page',
      slo: 'requests',
      stack: 'multi',
    });
    await fire(mailing, {
      alertname: 'RelayRequestErrorBudgetBurn',
      severity: 'ticket',
      slo: 'requests',
      stack: 'trial',
    });
    expect(await waitForMail(/RelayApiDown multi/)).toBeDefined();
    expect(await waitForMail(/RelayRequestErrorBudgetBurn trial/)).toBeDefined();
    expect((await mails()).some((m) => /RelayRequestErrorBudgetBurn multi/.test(m.Subject))).toBe(
      false,
    );
  }, 120_000);

  it('REQ-800: a sender with no password sends without logging in, to every address in ALERT_EMAIL_TO', async () => {
    const status = await (await fetch(url(sink, 9093, '/api/v2/status'))).text();
    expect(status).not.toContain('smtp_auth');
    await fire(sink, { alertname: 'SinkCheck', severity: 'ticket' });
    const mail = await waitForMail(/SinkCheck/);
    expect(mail?.From).toBe('sink@example.com');
    expect([...(mail?.To ?? [])].sort()).toEqual(['first@example.com', 'second@example.com']);
  }, 90_000);

  it('REQ-800: with no recipient it starts with no mail settings and keeps alerts in its UI', async () => {
    const status = await (await fetch(url(quiet, 9093, '/api/v2/status'))).text();
    expect(status).not.toContain('email_configs');
    expect(status).not.toContain('smtp_smarthost: mailpit');
    await fire(quiet, { alertname: 'RelayApiDown', severity: 'page', stack: 'trial' });
    const alerts = await (await fetch(url(quiet, 9093, '/api/v2/alerts'))).text();
    expect(alerts).toContain('RelayApiDown');
  });
});
