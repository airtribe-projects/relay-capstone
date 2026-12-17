import { spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import {
  copyFileSync,
  existsSync,
  linkSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { credentialTransportOk } from '@relay/engine';
import { describe, expect, it } from 'vitest';
import { drillApiBase, drillTransportOk, LOCAL_API } from '../../../scripts/drill-transport.mjs';
import {
  activeComposeFiles,
  collectResponse,
  composeEnv,
  composeFlags,
  killExpectation,
  ledgerHash,
  remainingMs,
  scaleSchedule,
  withOverride,
} from '../../../scripts/scale-drill-plan.mjs';

const effect = (key: string, to: string) => ({
  action: 'email.send',
  idempotency_key: key,
  payload: { to, fields: { subject: 'Expense', message: 'Approved' } },
  replayed: false,
  status: 200,
});

describe('scale-determinism drill', () => {
  it('REQ-641: hashes committed effects independently of arrival order, run IDs, and replays', () => {
    const first = [
      { ...effect('run_a:2', 'a@example.com'), seq: 1, ts: '09:00' },
      { ...effect('run_b:2', 'b@example.com'), seq: 2, ts: '09:01' },
    ];
    const second = [
      { ...effect('run_d:2', 'b@example.com'), seq: 1, ts: '10:00' },
      {
        ...effect('run_c:2', 'a@example.com'),
        payload: { fields: { message: 'Approved', subject: 'Expense' }, to: 'a@example.com' },
        seq: 2,
        ts: '10:01',
      },
      { ...effect('run_d:2', 'b@example.com'), replayed: true },
      { ...effect('run_c:2', 'a@example.com'), status: 503 },
    ];
    const hash = ledgerHash(first, ['run_a', 'run_b']);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(ledgerHash(second, ['run_c', 'run_d'])).toBe(hash);
  });

  it('REQ-641: detects changes to the effect and its logical idempotency key', () => {
    const original = effect('run_a:2', 'a@example.com');
    const hash = ledgerHash([original], ['run_a']);
    expect(ledgerHash([effect('run_a:3', 'a@example.com')], ['run_a'])).not.toBe(hash);
    expect(ledgerHash([effect('run_a:2', 'b@example.com')], ['run_a'])).not.toBe(hash);
    expect(ledgerHash([{ ...original, action: 'chat.message' }], ['run_a'])).not.toBe(hash);
    expect(ledgerHash([{ ...original, status: 201 }], ['run_a'])).not.toBe(hash);
    expect(ledgerHash([], ['run_a'])).not.toBe(hash);
  });

  it('REQ-641: rejects unknown, missing, or repeated keys on executed effects', () => {
    const original = effect('run_a:2', 'a@example.com');
    expect(() => ledgerHash([original], ['run_b'])).toThrow(/idempotency key/);
    expect(() => ledgerHash([{ ...original, idempotency_key: null }], ['run_a'])).toThrow(
      /idempotency key/,
    );
    expect(() => ledgerHash([original, original], ['run_a'])).toThrow(/duplicate/);
  });

  it('REQ-641: derives reproducible kill and drain targets and leaves work for ten workers', () => {
    const schedule = scaleSchedule(641, 24);
    expect(scaleSchedule(641, 24)).toEqual(schedule);
    expect(scaleSchedule(642, 24)).not.toEqual(schedule);
    for (const seed of [0, 1, 641, 642, 0xffffffff]) {
      const { killRuns, killIndex, drainIndex } = scaleSchedule(seed, 24);
      expect(killIndex).toBeGreaterThanOrEqual(0);
      expect(killIndex).toBeLessThan(3);
      expect(drainIndex).toBeGreaterThanOrEqual(0);
      expect(drainIndex).toBeLessThan(10);
      expect(killRuns).toBeGreaterThanOrEqual(3);
      expect(24 - killRuns).toBeGreaterThanOrEqual(10);
    }
  });
});

describe('scale-determinism drill kill expectation', () => {
  const row = (run_id: string, state: string, lease_owner: string | null) => ({
    run_id,
    state,
    lease_owner,
  });

  it('REQ-641: expects a reclaim for every run the killed worker still leased', () => {
    const rows = [
      row('run_a', 'leased', 'abc123:1'),
      row('run_b', 'leased', 'other:1'),
      row('run_c', 'ready', null),
      row('run_d', 'leased', 'abc123:2'),
    ];
    expect(killExpectation(rows, 'abc123')).toEqual({
      missedInjection: false,
      reclaimed: ['run_a', 'run_d'],
    });
  });

  it('REQ-641: reports a missed injection when the victim held no lease', () => {
    const rows = [row('run_a', 'leased', 'abc1234:1'), row('run_b', 'ready', 'abc123:1')];
    expect(killExpectation(rows, 'abc123')).toEqual({ missedInjection: true, reclaimed: [] });
  });
});

describe('scale-determinism drill poll bound', () => {
  it('REQ-641: bounds a poll by the time left, capped at the per-call limit', () => {
    expect(remainingMs(10_000, 4_000, 180_000)).toBe(6_000);
    expect(remainingMs(1_000_000, 4_000, 180_000)).toBe(180_000);
  });

  it('REQ-641: reports no time left at or past the deadline', () => {
    expect(remainingMs(4_000, 4_000, 180_000)).toBe(0);
    expect(remainingMs(4_000, 9_000, 180_000)).toBe(0);
  });
});

describe('scale-determinism drill compose files', () => {
  const none = () => false;

  it('REQ-641: defaults to compose.yaml and adds the override only when present', () => {
    expect(activeComposeFiles({}, none)).toEqual(['compose.yaml']);
    expect(activeComposeFiles({}, (file: string) => file === 'compose.override.yaml')).toEqual([
      'compose.yaml',
      'compose.override.yaml',
    ]);
  });

  it('REQ-641: honours COMPOSE_FILE and COMPOSE_PATH_SEPARATOR', () => {
    expect(activeComposeFiles({ COMPOSE_FILE: 'a.yaml:b.yaml' }, none)).toEqual([
      'a.yaml',
      'b.yaml',
    ]);
    expect(
      activeComposeFiles({ COMPOSE_FILE: 'a.yaml;b.yaml', COMPOSE_PATH_SEPARATOR: ';' }, none),
    ).toEqual(['a.yaml', 'b.yaml']);
  });

  it('REQ-641: reads COMPOSE_FILE from .env as compose does, with the shell taking precedence', () => {
    const dotEnv = (text: string) => ({
      exists: (file: string) => file === '.env',
      read: () => text,
    });
    const custom = dotEnv('# local stack\nCOMPOSE_FILE=custom.yaml:extra.yaml\n');
    expect(activeComposeFiles({}, custom.exists, custom.read)).toEqual([
      'custom.yaml',
      'extra.yaml',
    ]);
    expect(activeComposeFiles({ COMPOSE_FILE: 'shell.yaml' }, custom.exists, custom.read)).toEqual([
      'shell.yaml',
    ]);
    const windows = dotEnv('COMPOSE_FILE=a.yaml;b.yaml\nCOMPOSE_PATH_SEPARATOR=;\n');
    expect(activeComposeFiles({}, windows.exists, windows.read)).toEqual(['a.yaml', 'b.yaml']);
    const none = dotEnv('RELAY_DEMO_TOKEN=x\n');
    expect(activeComposeFiles({}, none.exists, none.read)).toEqual(['compose.yaml']);
  });

  it('REQ-575, REQ-641: both drills pin one compose selection for SQL, worker scaling and cleanup', () => {
    const windows = {
      exists: (file: string) => file === '.env',
      read: () => 'COMPOSE_FILE=a.yaml;b.yaml\nCOMPOSE_PATH_SEPARATOR=;\n',
    };
    // Implicit calls (the SQL helper, docker compose ps) then read exactly the files the arm extends.
    expect(composeEnv({}, windows.exists, windows.read)).toEqual({
      COMPOSE_FILE: 'a.yaml;b.yaml',
      COMPOSE_PATH_SEPARATOR: ';',
    });
    for (const drill of ['scale-drill.mjs', 'takeover-drill.mjs']) {
      const source = readFileSync(new URL(`../../../scripts/${drill}`, import.meta.url), 'utf8');
      expect(source, drill).toMatch(
        /Object\.assign\(process\.env, composeEnv\(process\.env, existsSync, read\)\)/,
      );
      expect(source, drill).toMatch(/activeComposeFiles\(process\.env, existsSync, read\)/);
      // No hard-coded file list that would drop an active override or .env selection.
      expect(source, drill).not.toMatch(/'-f', 'compose\.yaml'/);
    }
  });

  it('REQ-641: appends the drain override last and turns the list into -f flags', () => {
    const files = withOverride(['compose.yaml', 'compose.override.yaml'], '/tmp/x/compose.yaml');
    expect(files).toEqual(['compose.yaml', 'compose.override.yaml', '/tmp/x/compose.yaml']);
    expect(composeFlags(files)).toEqual([
      '-f',
      'compose.yaml',
      '-f',
      'compose.override.yaml',
      '-f',
      '/tmp/x/compose.yaml',
    ]);
  });
});

const fakeResponse = (statusCode = 200) =>
  Object.assign(new EventEmitter(), {
    statusCode,
    complete: true,
    setEncoding: () => undefined,
  });

describe('scale-determinism drill responses', () => {
  it('REQ-641: resolves the status and body once the response ends', async () => {
    const res = fakeResponse(201);
    const done = collectResponse(res);
    res.emit('data', '{"a"');
    res.emit('data', ':1}');
    res.emit('end');
    res.emit('close');
    await expect(done).resolves.toEqual({ status: 201, text: '{"a":1}' });
  });

  it('REQ-641: rejects when the response errors mid-body', async () => {
    const res = fakeResponse();
    const done = collectResponse(res);
    res.emit('data', '{');
    res.emit('error', new Error('socket hang up'));
    await expect(done).rejects.toThrow(/socket hang up/);
  });

  it('REQ-641: rejects when the response closes before end', async () => {
    const res = fakeResponse();
    const done = collectResponse(res);
    res.emit('data', '{');
    res.emit('close');
    await expect(done).rejects.toThrow(/closed before/);
  });

  it('REQ-641: rejects an ended response that was not complete', async () => {
    const res = Object.assign(fakeResponse(), { complete: false });
    const done = collectResponse(res);
    res.emit('end');
    await expect(done).rejects.toThrow(/incomplete/);
  });
});

const repo = fileURLToPath(new URL('../../..', import.meta.url));

// Preloaded into the drill and into a copy of node named docker, which then acts as the stub:
// it logs its arguments, blocks on the drill's own overlay (an `up --wait` that never returns)
// and answers anything else at once.
const PRELOAD = `
const { appendFileSync } = require('node:fs');
const { basename } = require('node:path');
if (/^docker(\\.exe)?$/i.test(basename(process.argv0))) {
  const args = [basename(process.argv[1]), ...process.argv.slice(2)];
  appendFileSync(process.env.STUB_DOCKER_LOG, JSON.stringify(args) + '\\n');
  if (args.some((arg) => arg.includes('relay-scale-drill-')))
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120000);
  process.exit(0);
}
// Windows has no catchable SIGTERM, so there the test replays it as the same process event.
if (process.send) {
  process.on('message', (name) => process.emit(name));
  process.channel.unref();
}
`;

function stubDocker() {
  const bin = mkdtempSync(join(tmpdir(), 'relay-scale-stub-'));
  const docker = join(bin, process.platform === 'win32' ? 'docker.exe' : 'docker');
  try {
    linkSync(process.execPath, docker);
  } catch {
    // A hard link can't cross volumes; a copy behaves the same.
    copyFileSync(process.execPath, docker);
  }
  writeFileSync(join(bin, 'preload.cjs'), PRELOAD);
  return bin;
}

async function mockWorld() {
  const posts: { path: string; body: unknown }[] = [];
  const server = createServer((req, res) => {
    let text = '';
    req.on('data', (chunk: Buffer) => (text += chunk.toString()));
    req.on('end', () => {
      if (req.method === 'POST') posts.push({ path: req.url ?? '', body: JSON.parse(text) });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ mode: 'chaos', fail_rate: 0.25, latency_ms: 40 }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('mock world has no port');
  return { server, posts, url: `http://127.0.0.1:${String(address.port)}` };
}

const argList = (line: string): string[] => {
  const value: unknown = JSON.parse(line);
  if (!Array.isArray(value) || !value.every((arg) => typeof arg === 'string'))
    throw new Error(`stub log line is not an argument list: ${line}`);
  return value;
};

async function until(check: () => boolean, ms: number) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('condition not met in time');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('scale-determinism drill cancellation', () => {
  it('REQ-641: SIGTERM stops an in-flight docker call and still runs the cleanup', async () => {
    const bin = stubDocker();
    const log = join(bin, 'docker.log');
    const world = await mockWorld();
    const drill = spawn(process.execPath, ['scripts/scale-drill.mjs'], {
      cwd: repo,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      env: {
        PATH: `${bin}${delimiter}${process.env['PATH'] ?? ''}`,
        SystemRoot: process.env['SystemRoot'],
        NODE_OPTIONS: `--require "${join(bin, 'preload.cjs').replaceAll('\\', '/')}"`,
        STUB_DOCKER_LOG: log,
        MOCK_WORLD_URL: world.url,
        RELAY_DEMO_TOKEN: 'stub-token',
        COMPOSE_FILE: 'compose.yaml',
      },
    });
    let stderr = '';
    if (!drill.stderr) throw new Error('drill stderr is not piped');
    drill.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    const exited = once(drill, 'exit');
    const calls = () =>
      existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').map(argList) : [];
    try {
      await until(() => calls().length === 1, 15_000);
      const interruptedAt = Date.now();
      if (process.platform === 'win32') drill.send('SIGTERM');
      else drill.kill('SIGTERM');
      await exited;
      // The stub blocks for two minutes, so a prompt exit means the call was killed.
      expect(Date.now() - interruptedAt).toBeLessThan(10_000);
      expect(drill.exitCode).toBe(1);
      expect(stderr).toMatch(/^FAIL REQ-641 cancelled by SIGTERM$/m);

      const [hung, restore, ...rest] = calls();
      const overlay = hung?.find((arg) => arg.includes('relay-scale-drill-'));
      expect(overlay).toBeDefined();
      expect(restore).toEqual([
        'compose',
        '-f',
        'compose.yaml',
        'up',
        '-d',
        '--no-build',
        '--no-deps',
        '--wait',
        '--scale',
        'worker=1',
        'worker',
      ]);
      expect(rest).toEqual([]);
      expect(world.posts).toEqual([
        { path: '/admin/config', body: { mode: 'chaos', fail_rate: 0.25, latency_ms: 40 } },
      ]);
      expect(existsSync(join(overlay ?? '', '..'))).toBe(false);
    } finally {
      drill.kill('SIGKILL');
      world.server.close();
      rmSync(bin, { recursive: true, force: true });
    }
  }, 30_000);
});

describe('drill credential transport', () => {
  it('REQ-269: a drill sends a credential over https, or over http to loopback only, inside the engine rule', () => {
    for (const ok of [
      'https://relay.example.com',
      'http://localhost:8080',
      'http://127.0.0.1:8080',
      'http://[::1]:8080',
    ])
      expect(drillTransportOk(ok), ok).toBe(true);
    // A one-word name resolves through the operator's DNS search domain, not a compose network.
    for (const refused of [
      'http://relay.example.com',
      'http://10.0.0.5:8080',
      'http://api:8080',
      'ftp://localhost',
      'nope',
    ])
      expect(drillTransportOk(refused), refused).toBe(false);
    for (const url of [
      'https://relay.example.com',
      'http://localhost:8080',
      'http://127.0.0.1',
      'http://[::1]',
      'http://203.0.113.5',
      'http://api:8080',
    ])
      if (drillTransportOk(url)) expect(credentialTransportOk(url), url).toBe(true);
  });

  it('REQ-264, REQ-385: the standalone keyed and intake-hold drills send the token only to their own api', () => {
    for (const drill of ['concurrency-keys-drill.mjs', 'intake-hold-drill.mjs']) {
      const source = readFileSync(new URL(`../../../scripts/${drill}`, import.meta.url), 'utf8');
      const pinned = source.indexOf(`process.env.RELAY_API_URL = '${LOCAL_API}';`);
      expect(pinned, drill).toBeGreaterThan(0);
      expect(source.indexOf("await import('./drill-helpers.mjs')"), drill).toBeGreaterThan(pinned);
    }
  });

  it('REQ-641: the drill api refuses a remote http RELAY_API_URL before it sends the token', async () => {
    expect(drillApiBase({})).toBe(LOCAL_API);
    expect(drillApiBase({ RELAY_API_URL: 'https://relay.example.com' })).toBe(
      'https://relay.example.com',
    );
    expect(() => drillApiBase({ RELAY_API_URL: 'http://relay.example.com' })).toThrow(
      /RELAY_API_URL .* must be https/,
    );
    // A listener on a non-loopback name would show the request; the refusal comes first.
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "import('./scripts/drill-helpers.mjs').then(({ api }) => api('GET', '/ops/flags')).then(() => console.log('sent'), (e) => console.log(e.message))",
      ],
      {
        cwd: fileURLToPath(new URL('../../..', import.meta.url)),
        env: {
          ...process.env,
          RELAY_API_URL: 'http://relay-drill.invalid:8080',
          RELAY_DEMO_TOKEN: 't',
        },
        stdio: ['ignore', 'pipe', 'inherit'],
      },
    );
    let out = '';
    child.stdout.on('data', (chunk: Buffer) => (out += chunk.toString()));
    await once(child, 'close');
    expect(out).toMatch(/no credential was sent/);
  });
});
