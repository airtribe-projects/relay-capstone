import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
import { parse } from 'yaml';

// REQ-800 (D-3330): the VPS monitoring's real Alloy pipeline, fed json-file lines as Docker
// writes them, into the real Loki. Only the Relay stacks' lines arrive, with their labels.
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8');
const record = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? { ...v } : {};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? Array.from<unknown>(v) : []);

const monitor = record(parse(read('deploy/hosted-trial/vps/monitor/compose.yaml')));
const imageOf = (name: string) => String(record(record(monitor['services'])[name])['image']);

const logs = mkdtempSync(join(tmpdir(), 'relay-monitor-logs-'));
const now = Date.now();
const line = (log: string, attrs?: Record<string, string>, ageMs = 0) =>
  JSON.stringify({
    log: `${log}\n`,
    stream: 'stdout',
    ...(attrs === undefined ? {} : { attrs }),
    time: new Date(now - ageMs).toISOString(),
  });
const container = (id: string, lines: readonly string[]) => {
  mkdirSync(join(logs, id));
  writeFileSync(join(logs, id, `${id}-json.log`), `${lines.join('\n')}\n`);
};
const relay = (project: string, service: string) => ({
  'com.docker.compose.project': project,
  'com.docker.compose.service': service,
});

let network: StartedNetwork;
let loki: StartedTestContainer;
let alloy: StartedTestContainer;

beforeAll(async () => {
  container('a'.repeat(64), [
    line(
      JSON.stringify({ level: 50, service: 'relay-worker', msg: 'step failed', run_id: 'run_1' }),
      relay('relay-multi', 'worker'),
      2000,
    ),
    line(
      JSON.stringify({ level: 30, service: 'relay-api', msg: 'ok' }),
      relay('relay-trial', 'api'),
      1000,
    ),
  ]);
  container('b'.repeat(64), [line('OTHER SITE LINE', relay('roamingbags', 'web'))]);
  container('c'.repeat(64), [line('UNLABELLED LINE')]);
  chmodSync(logs, 0o755);

  network = await new Network().start();
  loki = await new GenericContainer(imageOf('loki'))
    .withNetwork(network)
    .withNetworkAliases('loki')
    .withCommand(['-config.file=/etc/loki/loki.yml', '-store.retention=72h'])
    .withCopyContentToContainer([
      { content: read('ops/observability/loki/loki.yml'), target: '/etc/loki/loki.yml' },
    ])
    .withExposedPorts(3100)
    .withWaitStrategy(Wait.forHttp('/ready', 3100).withStartupTimeout(120_000))
    .start();
  alloy = await new GenericContainer(imageOf('alloy'))
    .withNetwork(network)
    .withCommand([
      'run',
      '--disable-reporting',
      '--storage.path=/var/lib/alloy/data',
      '/etc/alloy/config.alloy',
    ])
    .withCopyContentToContainer([
      {
        content: read('deploy/hosted-trial/vps/monitor/config.alloy'),
        target: '/etc/alloy/config.alloy',
      },
    ])
    .withBindMounts([{ source: logs, target: '/var/lib/docker/containers', mode: 'ro' }])
    .withWaitStrategy(Wait.forLogMessage(/graph evaluation/))
    .start();
}, 240_000);

afterAll(async () => {
  await alloy.stop();
  await loki.stop();
  await network.stop();
  rmSync(logs, { recursive: true, force: true });
});

type Stream = { labels: Record<string, unknown>; lines: string[] };

async function query(logql: string): Promise<Stream[]> {
  const url = new URL(`http://${loki.getHost()}:${String(loki.getMappedPort(3100))}`);
  url.pathname = '/loki/api/v1/query_range';
  url.searchParams.set('query', logql);
  url.searchParams.set('start', String((now - 3_600_000) * 1e6));
  url.searchParams.set('end', String((Date.now() + 60_000) * 1e6));
  const body = record(await (await fetch(url)).json());
  return list(record(body['data'])['result']).map((r) => ({
    labels: record(record(r)['stream']),
    lines: list(record(r)['values']).map((v) => String(list(v)[1])),
  }));
}

async function streams(): Promise<Stream[]> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    const found = await query('{project=~".+"}');
    if (found.flatMap((s) => s.lines).length >= 2 || Date.now() > deadline) return found;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

describe('REQ-800: the VPS monitoring’s log pipeline', () => {
  it('REQ-800: ships the Relay stacks’ lines with project, service and level labels', async () => {
    const found = await streams();
    const pick = (labels: Record<string, unknown>) => ({
      project: labels['project'],
      compose_service: labels['compose_service'],
      service: labels['service'],
      level: labels['level'],
      filename: labels['filename'],
    });
    expect(
      found
        .map((s) => pick(s.labels))
        .sort((a, b) => String(a.project).localeCompare(String(b.project))),
    ).toEqual([
      {
        project: 'relay-multi',
        compose_service: 'worker',
        service: 'relay-worker',
        level: 'error',
        filename: undefined,
      },
      {
        project: 'relay-trial',
        compose_service: 'api',
        service: 'relay-api',
        level: 'info',
        filename: undefined,
      },
    ]);
    // The line is what the container printed, so `| json | run_id=...` works on it.
    const worker = found.find((s) => s.labels['project'] === 'relay-multi');
    expect(JSON.parse(worker?.lines[0] ?? '{}')).toMatchObject({ run_id: 'run_1' });
  }, 90_000);

  it('REQ-800: drops other projects’ lines and lines without compose labels', async () => {
    const lines = (await streams()).flatMap((s) => s.lines).join('\n');
    expect(lines).not.toMatch(/OTHER SITE|UNLABELLED/);
  }, 90_000);
});
