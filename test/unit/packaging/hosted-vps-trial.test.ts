import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { parse as parseYaml } from 'yaml';

// REQ-486 part six (D-1718): the hosted trial on a VPS that runs other services too.
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8');
const record = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? { ...v } : {};
const list = (v: unknown): unknown[] => (Array.isArray(v) ? Array.from<unknown>(v) : []);

const TOKENS = {
  RELAY_DEMO_TOKEN: 'x'.repeat(43),
  RELAY_CHAOS_TOKEN: 'c'.repeat(40),
  CHAOS_GATE_TOKEN: 'g'.repeat(40),
  RELAY_DEMO_SECRETS_KEK: Buffer.alloc(32, 7).toString('base64'),
  RELAY_DEMO_GITHUB_TOKEN: 'h'.repeat(40),
  RELAY_VPS_POSTGRES_PASSWORD: 'p'.repeat(64),
};
const VPS = 'deploy/hosted-trial/vps/compose.vps.yaml';
const PROXY_NET = 'deploy/hosted-trial/vps/compose.vps-proxy-network.yaml';

// The gate exports COMPOSE_PROJECT_NAME and COMPOSE_FILE for its own stack; either would override
// the files and project name this test reads.
const hostEnv = { ...process.env };
delete hostEnv['COMPOSE_PROJECT_NAME'];
delete hostEnv['COMPOSE_FILE'];

function config(extra: readonly string[], profiles: readonly string[], env = {}) {
  const out = execFileSync(
    'docker',
    [
      'compose',
      ...['compose.yaml', 'compose.demo.yaml', VPS, ...extra].flatMap((f) => ['-f', f]),
      ...profiles.flatMap((p) => ['--profile', p]),
      'config',
      '--format',
      'json',
    ],
    { cwd: repoRoot, encoding: 'utf8', env: { ...hostEnv, ...TOKENS, ...env } },
  );
  return record(JSON.parse(out));
}

const trial = config([], ['demo']);
const services = record(trial['services']);
const service = (name: string) => record(services[name]);
const ONE_SHOT = new Set(['migrate', 'demo-secrets']);

describe('REQ-486: the hosted trial on a shared VPS', () => {
  it('REQ-486: runs as its own project, network and volume, with its own Postgres', () => {
    expect(trial['name']).toBe('relay-trial');
    expect(record(record(trial['networks'])['default'])['name']).toBe('relay-trial_default');
    expect(Object.keys(record(trial['volumes']))).toEqual(['pgdata']);
    expect(list(service('postgres')['volumes']).map((v) => record(v)['source'])).toEqual([
      'pgdata',
    ]);
    // Every app talks to the stack's own Postgres by its service name, never the host's.
    for (const name of ['api', 'worker', 'chaos', 'migrate', 'demo-secrets'])
      expect(String(record(service(name)['environment'])['DATABASE_URL']), name).toMatch(
        /@postgres:5432\//,
      );
  });

  it('REQ-486: the trial’s Postgres uses the password deploy.sh made, never the core relay:relay', () => {
    const password = TOKENS.RELAY_VPS_POSTGRES_PASSWORD;
    expect(record(service('postgres')['environment'])['POSTGRES_PASSWORD']).toBe(password);
    const urls = Object.entries(services).flatMap(([name, svc]) =>
      Object.entries(record(record(svc)['environment']))
        .filter(([, value]) => String(value).startsWith('postgres://'))
        .map(([key, value]) => [`${name}.${key}`, String(value)] as const),
    );
    expect(urls.map(([key]) => key).sort()).toEqual([
      'api.DATABASE_PURGE_URL',
      'api.DATABASE_URL',
      'chaos.DATABASE_URL',
      'demo-secrets.DATABASE_URL',
      'migrate.DATABASE_URL',
      'worker.DATABASE_URL',
    ]);
    for (const [key, url] of urls)
      expect(url, key).toBe(`postgres://relay:${password}@postgres:5432/relay`);
    expect(() => config([], ['demo'], { RELAY_VPS_POSTGRES_PASSWORD: '' })).toThrow(
      /RELAY_VPS_POSTGRES_PASSWORD/,
    );
  });

  it('REQ-486: publishes nothing but the edge, on loopback', () => {
    const published = Object.entries(services).flatMap(([name, s]) =>
      list(record(s)['ports']).map(
        (p) => `${name} ${String(record(p)['host_ip'])}:${String(record(p)['published'])}`,
      ),
    );
    expect(published).toEqual(['demo-edge 127.0.0.1:18088']);
    const withSite = record(config([], ['demo', 'site'])['services']);
    expect(list(record(withSite['site'])['ports']).map((p) => record(p)['host_ip'])).toEqual([
      '127.0.0.1',
    ]);
  });

  it('REQ-486: caps memory and CPU on every service, and restarts the long-running ones', () => {
    const all = { ...services, site: record(config([], ['demo', 'site'])['services'])['site'] };
    for (const [name, s] of Object.entries(all)) {
      const limits = record(record(record(record(s)['deploy'])['resources'])['limits']);
      expect(Number(limits['memory']), name).toBeGreaterThan(0);
      expect(Number(limits['cpus']), name).toBeGreaterThan(0);
      if (!ONE_SHOT.has(name)) expect(record(s)['restart'], name).toBe('unless-stopped');
    }
    expect(record(service('worker')['deploy'])['replicas']).toBe(2);
  });

  it('REQ-486: never mounts the Docker socket, so there is no gate and no kill switch', () => {
    expect(Object.keys(services)).not.toContain('chaos-gate');
    for (const [name, s] of Object.entries(services))
      for (const v of list(record(s)['volumes']))
        expect(String(record(v)['source']), name).not.toContain('docker.sock');
    expect(Object.keys(record(service('chaos')['environment']))).not.toContain('CHAOS_GATE_TOKEN');
    expect(Object.keys(record(service('chaos')['depends_on'])).sort()).toEqual([
      'mock-world',
      'postgres',
    ]);
    // No profile deploy.sh turns on starts the gate.
    const script = read('deploy/hosted-trial/vps/deploy.sh');
    const profiles = [...script.matchAll(/--profile (\w[\w-]*)/g)].map((m) => m[1]);
    expect([...new Set(profiles)].sort()).toEqual(['demo', 'site']);
    // Nothing is left on the gate's internal network, so it isn't made.
    expect(Object.keys(record(trial['networks']))).toEqual(['default']);
  });

  it('REQ-486: the edge is the hosted one, reading the visitor past the host proxy', () => {
    const edge = service('demo-edge');
    expect(list(edge['volumes']).map((v) => record(v)['source'])).toEqual([
      join(repoRoot, 'deploy/hosted-trial/edge.Caddyfile'),
    ]);
    expect(record(edge['environment'])).toEqual({
      PORT: '8088',
      RELAY_API_HOST: 'api',
      RELAY_CHAOS_HOST: 'chaos',
      RELAY_EDGE_TRUSTED_PROXIES: 'private_ranges',
    });
    // Behind a CDN the operator adds its ranges.
    const cdn = config([], ['demo'], {
      RELAY_EDGE_TRUSTED_PROXIES: 'private_ranges 173.245.48.0/20',
    });
    expect(record(record(record(cdn['services'])['demo-edge'])['environment'])).toMatchObject({
      RELAY_EDGE_TRUSTED_PROXIES: 'private_ranges 173.245.48.0/20',
    });
  });

  it('REQ-486: builds images of its own, and a label-reading Traefik routes only the edge', () => {
    const all = record(config([], ['demo', 'site'])['services']);
    const built = Object.entries(all)
      .filter(([, s]) => String(record(s)['image']).startsWith('relay'))
      .map(([name, s]) => `${name} ${String(record(s)['image'])}`)
      .sort();
    expect(built).toEqual([
      'api relay-trial-api:local',
      'chaos relay-trial-chaos:local',
      'demo-secrets relay-trial-api:local',
      'migrate relay-trial-worker:local',
      'site relay-trial-site:local',
      'worker relay-trial-worker:local',
    ]);
    for (const [name, s] of Object.entries(all))
      expect(record(record(s)['labels'])['traefik.enable'], name).toBe('false');
  });

  it('REQ-486: a proxy in a container reaches the edge on its own network, with Traefik labels', () => {
    const viaNet = config([PROXY_NET], ['demo'], {
      RELAY_VPS_PROXY_NETWORK: 'proxy-net',
      RELAY_VPS_DOMAIN: 'trial.example.com',
    });
    const edge = record(record(viaNet['services'])['demo-edge']);
    expect(record(record(edge['networks'])['proxy'])['aliases']).toEqual(['relay-trial-edge']);
    expect(record(record(viaNet['networks'])['proxy'])).toMatchObject({
      name: 'proxy-net',
      external: true,
    });
    expect(record(edge['labels'])).toMatchObject({
      'traefik.enable': 'true',
      'traefik.docker.network': 'proxy-net',
      'traefik.http.routers.relay-trial.rule': 'Host(`trial.example.com`)',
      'traefik.http.services.relay-trial.loadbalancer.server.port': '8088',
    });
  });

  it('REQ-486: the proxy snippets forward to the loopback edge and append the visitor', () => {
    const nginx = read('deploy/hosted-trial/vps/proxy/nginx.conf');
    expect(nginx).toContain('proxy_pass http://127.0.0.1:18088;');
    expect(nginx).toContain('proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;');
    expect(nginx).toContain('proxy_buffering off;');
    expect(read('deploy/hosted-trial/vps/proxy/Caddyfile')).toMatch(
      /reverse_proxy 127\.0\.0\.1:18088/,
    );
    expect(read('deploy/hosted-trial/vps/proxy/traefik.yml')).toContain(
      'url: http://127.0.0.1:18088',
    );
  });
});

describe('REQ-486: deploy.sh', () => {
  const dir = mkdtempSync(join(tmpdir(), 'relay-vps-'));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  // Stand-ins that record their arguments, so the script runs without Docker or a network.
  const fake = (name: string, body: string) => {
    writeFileSync(join(dir, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(dir, name), 0o755);
  };
  fake(
    'docker',
    `if [ "$2" = version ]; then echo 2.29.1; exit 0; fi\necho "$@" >> "${dir}/docker.log"`,
  );
  fake('curl', 'exit 0');
  const run = (args: readonly string[], env: Record<string, string> = {}) =>
    execFileSync('bash', ['deploy/hosted-trial/vps/deploy.sh', ...args], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: { PATH: `${dir}:${String(process.env.PATH)}`, HOME: dir, ...env },
    });

  it('REQ-486: makes the secrets once, readable by its owner only, and keeps them', () => {
    const envFile = join(dir, 'trial.env');
    run(['status'], { RELAY_VPS_ENV: envFile });
    expect(statSync(envFile).mode & 0o777).toBe(0o600);
    const first = readFileSync(envFile, 'utf8');
    for (const key of [
      'RELAY_DEMO_TOKEN',
      'RELAY_CHAOS_TOKEN',
      'RELAY_DEMO_SECRETS_KEK',
      'RELAY_DEMO_GITHUB_TOKEN',
      'CHAOS_GATE_TOKEN',
    ])
      expect(first, key).toMatch(new RegExp(`^${key}=[A-Za-z0-9+/]{43}=$`, 'm'));
    expect(first).toMatch(/^RELAY_VPS_POSTGRES_PASSWORD=[0-9a-f]{64}$/m);
    run(['status'], { RELAY_VPS_ENV: envFile });
    expect(readFileSync(envFile, 'utf8')).toBe(first);
  });

  it('REQ-486: runs one project from the three files, and down keeps the database', () => {
    const envFile = join(dir, 'down.env');
    rmSync(join(dir, 'docker.log'), { force: true });
    run(['down'], { RELAY_VPS_ENV: envFile });
    const calls = readFileSync(join(dir, 'docker.log'), 'utf8').trim().split('\n');
    expect(calls).toEqual([
      `compose -p relay-trial -f compose.yaml -f compose.demo.yaml -f ${VPS} --profile demo down --remove-orphans`,
    ]);
  });

  it('REQ-486: adds the site and the proxy network only when asked', () => {
    const envFile = join(dir, 'site.env');
    run(['status'], { RELAY_VPS_ENV: envFile });
    writeFileSync(
      envFile,
      readFileSync(envFile, 'utf8')
        .replace('RELAY_VPS_SITE_URL=', 'RELAY_VPS_SITE_URL=https://relay.example.com')
        .replace('RELAY_VPS_PROXY_NETWORK=', 'RELAY_VPS_PROXY_NETWORK=proxy-net')
        .replace('RELAY_VPS_DOMAIN=', 'RELAY_VPS_DOMAIN=trial.example.com'),
    );
    rmSync(join(dir, 'docker.log'), { force: true });
    run(['down'], { RELAY_VPS_ENV: envFile });
    expect(readFileSync(join(dir, 'docker.log'), 'utf8').trim()).toBe(
      `compose -p relay-trial -f compose.yaml -f compose.demo.yaml -f ${VPS} -f ${PROXY_NET} --profile demo --profile site down --remove-orphans`,
    );
  });

  it('REQ-486: up builds one image at a time, starts and waits, then checks the edge', () => {
    const envFile = join(dir, 'up.env');
    rmSync(join(dir, 'docker.log'), { force: true });
    rmSync(join(dir, 'edge-snippets'), { force: true });
    fake(
      'docker',
      `if [ "$2" = version ]; then echo 2.29.1; exit 0; fi\necho "PARALLEL=$COMPOSE_PARALLEL_LIMIT $*" >> "${dir}/docker.log"`,
    );
    const out = run(['up', '--build'], { RELAY_VPS_ENV: envFile });
    const base = `compose -p relay-trial -f compose.yaml -f compose.demo.yaml -f ${VPS} --profile demo`;
    expect(readFileSync(join(dir, 'docker.log'), 'utf8').trim().split('\n')).toEqual([
      `PARALLEL=1 ${base} build`,
      `PARALLEL= ${base} up -d --wait postgres`,
      `PARALLEL= ${base} exec -T postgres psql -q -v ON_ERROR_STOP=1 -U relay -d relay`,
      `PARALLEL= ${base} up -d --wait --remove-orphans`,
      // The old account's Prism-lite sits in an unused profile, so --remove-orphans keeps it.
      `PARALLEL= ${base} rm -sf prism-lite prism-migrate`,
      `PARALLEL= ${base} up -d --wait --no-build --no-deps --force-recreate demo-edge`,
    ]);
    expect(out).toContain('Trial is up: http://127.0.0.1:18088/ready answers 200');
    // The env file names every setting the operator may change.
    const env = readFileSync(envFile, 'utf8');
    for (const key of [
      'RELAY_VPS_EDGE_PORT',
      'RELAY_EDGE_TRUSTED_PROXIES',
      'RELAY_VPS_SITE_URL',
      'RELAY_VPS_TRY_URL',
      'RELAY_VPS_PROXY_NETWORK',
      'RELAY_VPS_DOMAIN',
      'RELAY_VPS_TRAEFIK_ENTRYPOINT',
      'RELAY_VPS_TRAEFIK_RESOLVER',
    ])
      expect(env, key).toMatch(new RegExp(`^${key}=`, 'm'));
  });

  it('REQ-486: up recreates the edge when its Caddy snippets change, and leaves it alone when they do not', () => {
    // Its own folder, so the stored snippet hash is this test's alone.
    const envFile = join(dir, 'snippets', 'trial.env');
    const stored = join(dir, 'snippets', 'edge-snippets');
    // The snippets are edited in a copy, so a run cut short leaves no stray snippet in the checkout.
    const vps = join(repoRoot, 'deploy/hosted-trial/vps');
    const copy = join(dir, 'snippet-copy');
    for (const folder of ['edge-site', 'edge-try', 'edge-monitor'])
      cpSync(join(vps, folder), join(copy, folder), { recursive: true });
    const tracked = () => ({
      // Recursive, so a stray file in a subfolder shows too.
      site: readdirSync(join(vps, 'edge-site'), { recursive: true }).sort(),
      try: readdirSync(join(vps, 'edge-try'), { recursive: true }).sort(),
      monitor: readdirSync(join(vps, 'edge-monitor'), { recursive: true }).sort(),
      status: execFileSync('git', ['status', '--porcelain', '--', 'deploy/hosted-trial/vps'], {
        cwd: repoRoot,
        encoding: 'utf8',
      }),
    });
    const before = tracked();
    // The build runs ${dir}/on-build once when it is there; ${dir}/fail-recreate fails the recreate.
    fake(
      'docker',
      [
        'if [ "$2" = version ]; then echo 2.29.1; exit 0; fi',
        `echo "$*" >> "${dir}/docker.log"`,
        'case "$*" in',
        `  *" build") if [ -f "${dir}/on-build" ]; then sh "${dir}/on-build"; rm -f "${dir}/on-build"; fi ;;`,
        `  *--force-recreate*) if [ -f "${dir}/fail-recreate" ]; then exit 1; fi ;;`,
        'esac',
        'exit 0',
      ].join('\n'),
    );
    const recreate = `compose -p relay-trial -f compose.yaml -f compose.demo.yaml -f ${VPS} --profile demo up -d --wait --no-build --no-deps --force-recreate demo-edge`;
    const up = () => {
      rmSync(join(dir, 'docker.log'), { force: true });
      run(['up', '--build'], { RELAY_VPS_ENV: envFile, RELAY_VPS_SNIPPETS_DIR: copy });
      return readFileSync(join(dir, 'docker.log'), 'utf8').trim().split('\n');
    };
    // deploy.sh's own snippets_hash, cut out of the script and run through bash, so the test
    // compares against the very hash the script stores.
    const hash = () =>
      execFileSync(
        'bash',
        [
          '-c',
          `eval "$(sed -n '/^snippets_hash() {$/,/^}$/p' deploy/hosted-trial/vps/deploy.sh)" && snippets_hash`,
        ],
        {
          cwd: repoRoot,
          encoding: 'utf8',
          env: { PATH: String(process.env.PATH), RELAY_VPS_SNIPPETS_DIR: copy },
        },
      ).trim();
    expect(readdirSync(join(copy, 'edge-try'))).toContain('off.caddy');
    const unchanged = hash();
    expect(unchanged).toMatch(/^[0-9a-f]{64}$/);
    // The hash follows every snippet's name and content: a new snippet changes it.
    const added = join(copy, 'edge-try', 'zz-added.caddy');
    try {
      writeFileSync(added, '# added\n');
      expect(hash()).not.toBe(unchanged);
      expect(tracked()).toEqual(before);
    } finally {
      rmSync(added, { force: true });
    }
    expect(hash()).toBe(unchanged);

    // The first up has nothing stored, so it recreates once and keeps the hash beside the env file.
    expect(up().at(-1)).toBe(recreate);
    expect(readFileSync(stored, 'utf8')).toBe(`${hash()}\n`);
    // Owner-only, like everything else beside the env file.
    expect(statSync(stored).mode & 0o777).toBe(0o600);
    // Unchanged snippets: the edge stays as it is.
    expect(up()).not.toContain(recreate);
    // A file an older deploy.sh left group-readable is made owner-only even when the hash is unchanged.
    chmodSync(stored, 0o664);
    expect(up()).not.toContain(recreate);
    expect(statSync(stored).mode & 0o777).toBe(0o600);
    // A snippet edited since the last up: the stored hash no longer matches, so the edge restarts.
    // A file left readable by others is made owner-only again when it is rewritten.
    writeFileSync(stored, `${'0'.repeat(64)}\n`);
    chmodSync(stored, 0o644);
    expect(up().at(-1)).toBe(recreate);
    expect(readFileSync(stored, 'utf8')).toBe(`${hash()}\n`);
    expect(statSync(stored).mode & 0o777).toBe(0o600);
    expect(up()).not.toContain(recreate);

    // A snippet edited while the images build: the edge loads it and the hash stored is its.
    const during = join(copy, 'edge-try', 'zz-during-build.caddy');
    try {
      writeFileSync(join(dir, 'on-build'), `printf '# during\\n' > '${during}'\n`);
      expect(up().at(-1)).toBe(recreate);
      expect(readFileSync(stored, 'utf8')).toBe(`${hash()}\n`);
      expect(hash()).not.toBe(unchanged);
      expect(tracked()).toEqual(before);
    } finally {
      rmSync(during, { force: true });
    }
    expect(up().at(-1)).toBe(recreate);
    expect(readFileSync(stored, 'utf8')).toBe(`${unchanged}\n`);

    // A failed recreate and a failed hash both stop up before storing, so the next up retries.
    const stale = `${'0'.repeat(64)}\n`;
    writeFileSync(stored, stale);
    try {
      writeFileSync(join(dir, 'fail-recreate'), '');
      expect(() => up()).toThrow(/couldn't recreate the edge/);
    } finally {
      rmSync(join(dir, 'fail-recreate'), { force: true });
    }
    expect(readFileSync(stored, 'utf8')).toBe(stale);
    const sha256sum = execFileSync('bash', ['-c', 'command -v sha256sum'], {
      encoding: 'utf8',
      env: { PATH: String(process.env.PATH) },
    }).trim();
    try {
      // A sha256sum that logs to the call log, so its order against the build shows, and that
      // starts failing once the build has run, so only the hash after it fails.
      fake(
        'sha256sum',
        `echo sha256sum >> "${dir}/docker.log"\nif [ -f "${dir}/fail-hash" ]; then exit 1; fi\nexec "${sha256sum}" "$@"`,
      );
      writeFileSync(join(dir, 'on-build'), `touch '${dir}/fail-hash'\n`);
      expect(() => up()).toThrow(/couldn't hash the edge's snippets/);
      const calls = readFileSync(join(dir, 'docker.log'), 'utf8').trim().split('\n');
      const build = calls.findIndex((c) => c.endsWith(' build'));
      expect(build).toBeGreaterThan(-1);
      // The early hash ran through the stand-in before the build, and the late one after it.
      expect(calls.slice(0, build)).toContain('sha256sum');
      expect(calls.slice(build + 1)).toContain('sha256sum');
      expect(calls).not.toContain(recreate);
    } finally {
      rmSync(join(dir, 'sha256sum'), { force: true });
      rmSync(join(dir, 'fail-hash'), { force: true });
    }
    expect(readFileSync(stored, 'utf8')).toBe(stale);
    expect(up().at(-1)).toBe(recreate);
    expect(readFileSync(stored, 'utf8')).toBe(`${unchanged}\n`);

    // The env file's folder gone by the time the hash is written: it is made again.
    writeFileSync(join(dir, 'on-build'), `rm -rf '${join(dir, 'snippets')}'\n`);
    expect(up().at(-1)).toBe(recreate);
    expect(readFileSync(stored, 'utf8')).toBe(`${unchanged}\n`);
    // The folder it made is owner-only too.
    expect(statSync(join(dir, 'snippets')).mode & 0o777).toBe(0o700);

    // A missing hash file counts as changed even when the hash comes out equal to what a missing
    // file reads as (a hash that is empty): the edge is recreated and the folder and file made.
    const realMv = execFileSync('bash', ['-c', 'command -v mv'], {
      encoding: 'utf8',
      env: { PATH: String(process.env.PATH) },
    }).trim();
    writeFileSync(join(dir, 'on-build'), `rm -rf '${join(dir, 'snippets')}'\n`);
    try {
      fake('sha256sum', 'exit 0');
      expect(up().at(-1)).toBe(recreate);
    } finally {
      rmSync(join(dir, 'sha256sum'), { force: true });
    }
    expect(readFileSync(stored, 'utf8')).toBe('\n');

    // Owner-only from the first write: with a chmod that does nothing, an older file left readable
    // by others still ends up 600, and the new file is already 600 when it is moved into place.
    writeFileSync(stored, stale);
    chmodSync(stored, 0o644);
    try {
      fake('chmod', 'exit 0');
      fake(
        'mv',
        `case "$2" in *edge-snippets.*) stat -c %a "$2" > "${dir}/mode-at-mv" ;; esac\nexec "${realMv}" "$@"`,
      );
      expect(up().at(-1)).toBe(recreate);
    } finally {
      rmSync(join(dir, 'chmod'), { force: true });
      rmSync(join(dir, 'mv'), { force: true });
    }
    expect(readFileSync(join(dir, 'mode-at-mv'), 'utf8').trim()).toBe('600');
    expect(readFileSync(stored, 'utf8')).toBe(`${unchanged}\n`);
    expect(statSync(stored).mode & 0o777).toBe(0o600);
    // A failed write stops up with a message, keeps the old hash and leaves no half-written file.
    writeFileSync(stored, stale);
    try {
      fake('chmod', 'exit 1');
      expect(() => up()).toThrow(/couldn't store the edge's snippet hash/);
    } finally {
      rmSync(join(dir, 'chmod'), { force: true });
    }
    expect(readFileSync(stored, 'utf8')).toBe(stale);
    expect(
      readdirSync(join(dir, 'snippets')).filter((f) => f.startsWith('edge-snippets.')),
    ).toEqual([]);

    // Nothing in the checkout's snippet folders changed.
    expect(tracked()).toEqual(before);
  });

  it('REQ-486: sets the Postgres password on every up through stdin, adds one to an older env file, and refuses a weak one', () => {
    const envFile = join(dir, 'pg.env');
    run(['status'], { RELAY_VPS_ENV: envFile });
    const password = /^RELAY_VPS_POSTGRES_PASSWORD=(.+)$/m.exec(readFileSync(envFile, 'utf8'))?.[1];
    expect(password).toMatch(/^[0-9a-f]{64}$/);
    fake(
      'docker',
      [
        'if [ "$2" = version ]; then echo 2.29.1; exit 0; fi',
        `case "$*" in *" exec "*) cat > "${dir}/stdin.log" ;; esac`,
        `echo "$*" >> "${dir}/docker.log"`,
      ].join('\n'),
    );
    rmSync(join(dir, 'docker.log'), { force: true });
    run(['up', '--build'], { RELAY_VPS_ENV: envFile });
    expect(readFileSync(join(dir, 'stdin.log'), 'utf8')).toBe(
      `ALTER ROLE relay PASSWORD '${password ?? ''}';\n`,
    );
    expect(readFileSync(join(dir, 'docker.log'), 'utf8')).not.toContain(password ?? '');
    // An env file from before the password gets one, kept on later runs.
    const old = join(dir, 'old.env');
    writeFileSync(
      old,
      readFileSync(envFile, 'utf8').replace(/^RELAY_VPS_POSTGRES_PASSWORD=.*\n/m, ''),
      { mode: 0o600 },
    );
    expect(run(['status'], { RELAY_VPS_ENV: old })).toContain('Added RELAY_VPS_POSTGRES_PASSWORD');
    const added = readFileSync(old, 'utf8');
    expect(added).toMatch(/^RELAY_VPS_POSTGRES_PASSWORD=[0-9a-f]{64}$/m);
    run(['status'], { RELAY_VPS_ENV: old });
    expect(readFileSync(old, 'utf8')).toBe(added);
    writeFileSync(
      old,
      added.replace(/^RELAY_VPS_POSTGRES_PASSWORD=.*$/m, 'RELAY_VPS_POSTGRES_PASSWORD=relay'),
    );
    expect(() => run(['status'], { RELAY_VPS_ENV: old })).toThrow(/24 or more/);
    writeFileSync(
      old,
      added.replace(
        /^RELAY_VPS_POSTGRES_PASSWORD=.*$/m,
        `RELAY_VPS_POSTGRES_PASSWORD=${'a'.repeat(30)}@x`,
      ),
    );
    expect(() => run(['status'], { RELAY_VPS_ENV: old })).toThrow(/24 or more/);
  });

  it('REQ-486: refuses a Compose too old for the override tags, or one it cannot read', () => {
    fake('docker', 'echo 2.20.3');
    expect(() => run(['status'], { RELAY_VPS_ENV: join(dir, 'old.env') })).toThrow(
      /2\.24\.4 or later/,
    );
    // !override needs the compose-go that 2.24.4 brought in, so the patch number counts too.
    fake('docker', 'echo v2.24.3');
    expect(() => run(['status'], { RELAY_VPS_ENV: join(dir, 'old.env') })).toThrow(
      /2\.24\.4 or later/,
    );
    fake('docker', 'echo 2.24.4-desktop.1');
    expect(run(['status'], { RELAY_VPS_ENV: join(dir, 'compose-ok.env') })).not.toContain(
      'too old',
    );
    fake('docker', 'echo dev-build');
    expect(() => run(['status'], { RELAY_VPS_ENV: join(dir, 'odd.env') })).toThrow(
      /can't read the docker compose version/,
    );
  });

  it('REQ-486: appends settings on a line of their own when the env file lacks a final newline', () => {
    const envFile = join(dir, 'no-newline.env');
    fake(
      'docker',
      `if [ "$2" = version ]; then echo 2.29.1; exit 0; fi\necho "$@" >> "${dir}/docker.log"`,
    );
    run(['status'], { RELAY_VPS_ENV: envFile });
    const made = readFileSync(envFile, 'utf8');
    writeFileSync(
      envFile,
      made
        .replace(/^# The trial's Postgres.*\n/m, '')
        .replace(/^RELAY_VPS_POSTGRES_PASSWORD=.*\n/m, '')
        .replace(/^RELAY_VPS_ACCOUNT=.*\n/m, '')
        .concat('RELAY_VPS_ACCOUNT=true'),
      { mode: 0o600 },
    );
    run(['status'], { RELAY_VPS_ENV: envFile });
    const fixed = readFileSync(envFile, 'utf8');
    expect(fixed).toMatch(/^RELAY_VPS_ACCOUNT=true$/m);
    expect(fixed).toMatch(/^RELAY_VPS_POSTGRES_PASSWORD=[0-9a-f]{64}$/m);
    expect(fixed).toMatch(/^RELAY_DEMO_ACCOUNT_PASSWORD=[A-Za-z0-9]{20}$/m);
    expect(fixed).toMatch(/^PRISM_GATEWAY_PASSWORD=[A-Za-z0-9]{20}$/m);
  });

  it('REQ-486: bounds each readiness request, so a stalled edge cannot hold up past the deadline', () => {
    const envFile = join(dir, 'ready.env');
    fake(
      'docker',
      `if [ "$2" = version ]; then echo 2.29.1; exit 0; fi\necho "$@" >> "${dir}/docker.log"`,
    );
    fake('curl', `echo "$@" >> "${dir}/curl.log"`);
    rmSync(join(dir, 'curl.log'), { force: true });
    run(['up', '--build'], { RELAY_VPS_ENV: envFile });
    expect(readFileSync(join(dir, 'curl.log'), 'utf8')).toMatch(/--max-time \d+ /);
    fake('curl', 'exit 0');
  });

  it('REQ-486: waits for readiness until a deadline, not a fixed number of tries', () => {
    const envFile = join(dir, 'ready.env');
    // Each try stalls a second and the pause between tries is instant, so a 30-try loop would
    // take 30 s; a 3-second deadline must stop it after about three, each capped at the time left.
    fake('curl', `echo "$@" >> "${dir}/curl.log"\n/bin/sleep 1\nexit 28`);
    fake('sleep', 'exit 0');
    rmSync(join(dir, 'curl.log'), { force: true });
    const started = Date.now();
    try {
      expect(() =>
        run(['status'], { RELAY_VPS_ENV: envFile, RELAY_VPS_READY_SECONDS: '3' }),
      ).toThrow(/didn't answer \/ready within 3 s/);
    } finally {
      rmSync(join(dir, 'sleep'));
      fake('curl', 'exit 0');
    }
    expect(Date.now() - started).toBeLessThan(15_000);
    const limits = readFileSync(join(dir, 'curl.log'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => Number(/--max-time (\d+) /.exec(line)?.[1]));
    expect(limits.length).toBeGreaterThan(0);
    expect(limits.length).toBeLessThan(10);
    for (const limit of limits) {
      expect(limit).toBeGreaterThanOrEqual(1);
      expect(limit).toBeLessThanOrEqual(3);
    }
  });

  it('REQ-486: refuses a readiness wait that is not a whole number of seconds', () => {
    expect(() =>
      run(['status'], { RELAY_VPS_ENV: join(dir, 'ready.env'), RELAY_VPS_READY_SECONDS: '1m' }),
    ).toThrow(/RELAY_VPS_READY_SECONDS must be a whole number/);
  });

  it('REQ-486: keeps the secrets file outside the repository', () => {
    expect(() => run(['status'], { RELAY_VPS_ENV: 'trial.env' })).toThrow(/absolute path/);
  });

  describe('pulling the images CI built (D-1845)', () => {
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim();
    const head = git('rev-parse', 'HEAD');
    // A docker that answers `image inspect` with the revision the test picks.
    const pullingDocker = () => {
      fake(
        'docker',
        [
          'if [ "$2" = version ]; then echo 2.29.1; exit 0; fi',
          'if [ "$1" = image ]; then',
          '  case "$5" in *worker*) if [ -n "$FAKE_REV_WORKER" ]; then echo "$FAKE_REV_WORKER"; exit 0; fi ;; esac',
          '  echo "$FAKE_REV"; exit 0',
          'fi',
          `echo "$RELAY_TRIAL_IMAGES:$RELAY_TRIAL_TAG $*" >> "${dir}/docker.log"`,
        ].join('\n'),
      );
    };
    const calls = () => readFileSync(join(dir, 'docker.log'), 'utf8').trim().split('\n');

    it('REQ-486: up pulls the trial images from GHCR, checks they match the checkout, and never builds', () => {
      pullingDocker();
      rmSync(join(dir, 'docker.log'), { force: true });
      rmSync(join(dir, 'edge-snippets'), { force: true });
      const env = { RELAY_VPS_ENV: join(dir, 'pull.env'), FAKE_REV: head };
      run(['up'], env);
      const g = 'ghcr.io/geopjinfo/relay-trial';
      // trial names the commit through the api; every image is then pulled by that commit.
      expect(calls()).toEqual([
        `: pull ${g}-api:trial`,
        `: pull ${g}-api:sha-${head}`,
        `: pull ${g}-worker:sha-${head}`,
        `: pull ${g}-chaos:sha-${head}`,
        `${g}:sha-${head} compose -p relay-trial -f compose.yaml -f compose.demo.yaml -f ${VPS} --profile demo up -d --wait postgres`,
        `${g}:sha-${head} compose -p relay-trial -f compose.yaml -f compose.demo.yaml -f ${VPS} --profile demo exec -T postgres psql -q -v ON_ERROR_STOP=1 -U relay -d relay`,
        `${g}:sha-${head} compose -p relay-trial -f compose.yaml -f compose.demo.yaml -f ${VPS} --profile demo up -d --wait --remove-orphans --no-build`,
        `${g}:sha-${head} compose -p relay-trial -f compose.yaml -f compose.demo.yaml -f ${VPS} --profile demo rm -sf prism-lite prism-migrate`,
        `${g}:sha-${head} compose -p relay-trial -f compose.yaml -f compose.demo.yaml -f ${VPS} --profile demo up -d --wait --no-build --no-deps --force-recreate demo-edge`,
      ]);
    });

    it('REQ-486: refuses images older than an image change in the checkout, or from a commit it lacks', () => {
      pullingDocker();
      const envFile = join(dir, 'stale.env');
      // The commit before the newest change to apps/: the checkout has changed the images since.
      const stale = git('rev-parse', `${git('log', '-1', '--format=%H', '--', 'apps')}~1`);
      expect(() => run(['up'], { RELAY_VPS_ENV: envFile, FAKE_REV: stale })).toThrow(
        /changed the images since/,
      );
      expect(() => run(['up'], { RELAY_VPS_ENV: envFile, FAKE_REV: 'f'.repeat(40) })).toThrow(
        /git pull first/,
      );
      expect(() => run(['up'], { RELAY_VPS_ENV: envFile, FAKE_REV: '' })).toThrow(
        /carries no commit/,
      );
      // Images of two commits under one tag are refused, whatever pulled them.
      expect(() =>
        run(['up', '--tag', 'sha-abc123'], {
          RELAY_VPS_ENV: envFile,
          FAKE_REV: head,
          FAKE_REV_WORKER: 'e'.repeat(40),
        }),
      ).toThrow(/pull a tag of one commit/);
      expect(() =>
        run(['up', '--tag', 'sha-abc123'], {
          RELAY_VPS_ENV: envFile,
          FAKE_REV: '',
          FAKE_REV_WORKER: head,
        }),
      ).toThrow(/relay-trial-api:sha-abc123 carries no commit/);
    });

    it('REQ-486: --tag pulls the images of the commit it names, and refuses a tag Docker would not take', () => {
      pullingDocker();
      rmSync(join(dir, 'docker.log'), { force: true });
      const envFile = join(dir, 'tag.env');
      run(['up', '--tag', 'sha-abc123'], { RELAY_VPS_ENV: envFile, FAKE_REV: 'f'.repeat(40) });
      expect(calls()[0]).toBe(': pull ghcr.io/geopjinfo/relay-trial-api:sha-abc123');
      expect(calls().at(-1)).toMatch(/^ghcr\.io\/geopjinfo\/relay-trial:sha-abc123 compose /);
      expect(() => run(['up', '--tag', 'a;b'], { RELAY_VPS_ENV: envFile })).toThrow(
        /is not a Docker tag/,
      );
      expect(() => run(['up', '--fast'], { RELAY_VPS_ENV: envFile })).toThrow(/unknown option/);
      expect(() =>
        run(['up', '--tag', 'sha-abc123', '--build'], { RELAY_VPS_ENV: envFile }),
      ).toThrow(/don't go together/);
    });

    it('REQ-486: pulls the site image too once the env file asks for the landing page', () => {
      pullingDocker();
      const envFile = join(dir, 'pull-site.env');
      run(['status'], { RELAY_VPS_ENV: envFile });
      writeFileSync(
        envFile,
        readFileSync(envFile, 'utf8').replace(
          'RELAY_VPS_SITE_URL=',
          'RELAY_VPS_SITE_URL=https://relay.example.com',
        ),
      );
      rmSync(join(dir, 'docker.log'), { force: true });
      run(['up'], { RELAY_VPS_ENV: envFile, FAKE_REV: head });
      expect(calls().filter((c) => c.includes(' pull '))).toHaveLength(5);
      expect(calls()[4]).toBe(`: pull ghcr.io/geopjinfo/relay-trial-site:sha-${head}`);
      expect(
        calls().some((c) =>
          c.includes('--profile demo --profile site up -d --wait --remove-orphans'),
        ),
      ).toBe(true);
    });

    it('REQ-486: the image names follow RELAY_TRIAL_IMAGES and RELAY_TRIAL_TAG, and stay local without them', () => {
      const pulled = record(
        config([], ['demo', 'site'], {
          RELAY_TRIAL_IMAGES: 'ghcr.io/geopjinfo/relay-trial',
          RELAY_TRIAL_TAG: 'trial',
        })['services'],
      );
      for (const [name, app] of [
        ['api', 'api'],
        ['demo-secrets', 'api'],
        ['worker', 'worker'],
        ['migrate', 'worker'],
        ['chaos', 'chaos'],
        ['site', 'site'],
      ])
        expect(record(pulled[name ?? ''])['image'], name).toBe(
          `ghcr.io/geopjinfo/relay-trial-${app ?? ''}:trial`,
        );
    });
  });
});

describe('REQ-486: the trial-images workflow (D-1845)', () => {
  const workflow = read('.github/workflows/trial-images.yml');
  const script = read('deploy/hosted-trial/vps/deploy.sh');

  // Since REQ-804 the build follows ci.yml's main-push run, so "every path" means ci.yml's push
  // filter lets each image path through.
  it('REQ-486: rebuilds on main for every path deploy.sh treats as part of the images', () => {
    const listed = /IMAGE_PATHS=\(([^)]*)\)/.exec(script)?.[1] ?? '';
    const ours = listed
      .split(/\s+/)
      .filter(Boolean)
      .map((p) => p.replace(/^'|'$/g, ''));
    expect(ours).toContain('THIRD_PARTY_NOTICES.md');
    const ci = read('.github/workflows/ci.yml');
    const push = /\n {2}push:\n {4}branches: \[main\]\n {4}paths:\n((?: {6}- "[^"]+"\n)+)/.exec(ci);
    const filter = [...(push?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((m) => m[1] ?? '');
    // GitHub applies the patterns in order; the last one that matches decides.
    const glob = (g: string) =>
      new RegExp(
        `^${g
          .replace(/\./g, '\\.')
          .replace(/\*\*\//g, '(.*/)?')
          .replace(/\*\*/g, '.*')
          .replace(/(?<!\.)\*/g, '[^/]*')}$`,
      );
    const runs = (file: string) =>
      filter.reduce<boolean>(
        (hit, p) =>
          p.startsWith('!')
            ? glob(p.slice(1)).test(file)
              ? false
              : hit
            : glob(p).test(file) || hit,
        false,
      );
    for (const p of ours) {
      const dir = !p.includes('*') && statSync(join(repoRoot, p)).isDirectory();
      const files = dir ? [`${p}/x.ts`, `${p}/docs/x.md`] : [p.replace('*', 'x')];
      for (const file of files) expect(runs(file), file).toBe(true);
    }
    expect(runs('docs/RUNBOOK.md')).toBe(false);
    expect(workflow).toMatch(
      /workflow_run:\n {4}workflows: \[ci\]\n {4}types: \[completed\]\n {4}branches: \[main\]/,
    );
    expect(workflow).toMatch(/^ {2}workflow_dispatch:$/m);
  });

  const yml = () => {
    const rec = (v: unknown): Record<string, unknown> =>
      typeof v === 'object' && v !== null && !Array.isArray(v) ? { ...v } : {};
    const jobs = rec(rec(parseYaml(workflow))['jobs']);
    return (name: string) => rec(jobs[name]);
  };

  describe('REQ-804: the tested job', () => {
    const job = yml()('tested');
    const steps = Array.isArray(job['steps']) ? Array.from<unknown>(job['steps']) : [];
    const first: unknown = steps[0];
    const body =
      typeof first === 'object' && first !== null && 'run' in first && typeof first.run === 'string'
        ? first.run
        : '';
    const dir = mkdtempSync(join(tmpdir(), 'relay-trial-tested-'));
    afterAll(() => {
      rmSync(dir, { recursive: true, force: true });
    });
    // gh stub: answers total_count from GH_COUNT_<event>, 0 when unset.
    writeFileSync(
      join(dir, 'gh'),
      '#!/usr/bin/env bash\ncase "$2" in *event=push*) echo "${GH_COUNT_push:-0}";; *) echo "${GH_COUNT_dispatch:-0}";; esac\n',
    );
    chmodSync(join(dir, 'gh'), 0o755);
    const tested = (env: Record<string, string>) => {
      const out = join(dir, 'out');
      writeFileSync(out, '');
      const r = spawnSync('bash', ['-e', '-c', body], {
        encoding: 'utf8',
        env: {
          PATH: `${dir}:${process.env['PATH'] ?? ''}`,
          GITHUB_OUTPUT: out,
          GITHUB_REPOSITORY: 'o/relay',
          GITHUB_SHA: 'headsha',
          GITHUB_REF: 'refs/heads/main',
          RUN_SHA: 'runsha',
          RUN_REPO: 'o/relay',
          ...env,
        },
      });
      expect(r.status, r.stderr).toBe(0);
      return Object.fromEntries(
        readFileSync(out, 'utf8')
          .trim()
          .split('\n')
          .map((l): [string, string] => [l.split('=')[0] ?? '', l.split('=')[1] ?? '']),
      );
    };
    const run = { EVENT: 'workflow_run', RUN_CONCLUSION: 'success', RUN_EVENT: 'push' };

    it('REQ-804: a passing ci run for a push to main in this repository is tested, at the commit it ran on', () => {
      expect(tested(run)).toEqual({ sha: 'runsha', tested: 'true' });
      expect(tested({ ...run, RUN_EVENT: 'workflow_dispatch' })['tested']).toBe('true');
    });

    it('REQ-804: a failed run, a pull request run or a fork run is not tested', () => {
      expect(tested({ ...run, RUN_CONCLUSION: 'failure' })['tested']).toBe('false');
      expect(tested({ ...run, RUN_CONCLUSION: 'cancelled' })['tested']).toBe('false');
      expect(tested({ ...run, RUN_EVENT: 'pull_request' })['tested']).toBe('false');
      expect(tested({ ...run, RUN_REPO: 'fork/relay' })['tested']).toBe('false');
    });

    it('REQ-804: a manual run on main is tested only when ci passed on its commit; on a branch never', () => {
      expect(tested({ EVENT: 'workflow_dispatch' })).toEqual({ sha: 'headsha', tested: 'false' });
      expect(tested({ EVENT: 'workflow_dispatch', GH_COUNT_push: '1' })['tested']).toBe('true');
      expect(
        tested({ EVENT: 'workflow_dispatch', GH_COUNT_push: '1', GITHUB_REF: 'refs/heads/x' })[
          'tested'
        ],
      ).toBe('false');
    });
  });

  it('REQ-804: images build the tested commit, and only a tested commit moves trial', () => {
    const job = yml();
    expect(job('images')['needs']).toBe('tested');
    expect(job('images')['if']).toBe(
      "github.event_name == 'workflow_dispatch' || needs.tested.outputs.tested == 'true'",
    );
    expect(job('trial-tag')['needs']).toEqual(['tested', 'images']);
    expect(job('trial-tag')['if']).toBe("needs.tested.outputs.tested == 'true'");
    for (const name of ['images', 'trial-tag'])
      expect(job(name)['env']).toMatchObject({ SHA: '${{ needs.tested.outputs.sha }}' });
    expect(workflow).toContain('ref: ${{ env.SHA }}');
    expect(workflow).not.toMatch(/\$\{\{ github\.sha \}\}/);
    expect(workflow).toMatch(
      /workflow_run:\n {4}workflows: \[ci\]\n {4}types: \[completed\]\n {4}branches: \[main\]/,
    );
  });

  it('REQ-486: pushes amd64 images by commit, pins every action, and moves trial only after all are pushed', () => {
    for (const m of workflow.matchAll(/uses: (\S+)/g)) expect(m[1], m[1]).toMatch(/@[0-9a-f]{40}$/);
    expect(workflow).toContain('platforms: linux/amd64');
    expect(workflow).toContain('tags: ${{ env.IMAGE }}:sha-${{ env.SHA }}');
    // Prism-lite since the add-ons (REQ-653, D-1974).
    expect(workflow).toMatch(/app: \[api, worker, chaos, site, prism-lite\]/);
    expect(workflow).toMatch(/trial-tag:\n {4}needs: \[tested, images\]/);
    // One run per ref at a time; only main moves trial, and the api, which deploy.sh reads, last.
    // A ci run that can't build (failed, a pull request) gets its own group, so it never cancels one.
    expect(workflow).toContain(
      "&& format('trial-images-{0}', github.ref) || github.run_id }}\n  cancel-in-progress: true",
    );
    expect(workflow).toMatch(/trial-tag:[\s\S]*if: needs\.tested\.outputs\.tested == 'true'/);
    expect(workflow).toContain('apps="${apps} api"');
    expect(workflow).toMatch(/^permissions:\n {2}contents: read$/m);
    // Only the GITHUB_TOKEN: no stored secret reaches this workflow.
    expect([...workflow.matchAll(/secrets\.(\w+)/g)].map((m) => m[1])).toEqual([
      'GITHUB_TOKEN',
      'GITHUB_TOKEN',
    ]);
  });

  it('REQ-486: builds the site from RELAY_TRIAL_SITE_URL alone, with the console at its /console/ (D-3043)', () => {
    expect(workflow).not.toContain('RELAY_TRIAL_TRY_URL');
    expect(workflow).not.toContain('RELAY_SITE_TRY_URL');
    expect(workflow).toMatch(/if \[ "\$\{APP\}" = site \] && \[ -z "\$\{SITE_URL\}" \]; then/);
    expect(workflow).toContain('echo "console=${SITE_URL%/}/console/" >> "$GITHUB_OUTPUT"');
    expect(workflow).toContain("format('RELAY_SITE_CONSOLE_URL={0}', steps.want.outputs.console)");
    expect(workflow).toContain("SITE: ${{ vars.RELAY_TRIAL_SITE_URL != '' }}");
  });
});
