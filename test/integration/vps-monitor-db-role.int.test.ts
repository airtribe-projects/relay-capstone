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
import { parse } from 'yaml';

// REQ-800 (D-3333): monitor-role.sql, fed to psql the way monitor.sh feeds it, gives
// postgres_exporter a login that reads the statistics and no table data, and the real exporter
// reports the database up through it.
const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const read = (path: string): string => readFileSync(join(repoRoot, path), 'utf8');
const imageOf = (file: string, name: string): string =>
  new RegExp(`image: (${name.replace('/', '\\/')}:\\S+)`).exec(read(file))?.[1] ?? 'missing';
const POSTGRES = imageOf('compose.yaml', 'pgvector/pgvector');
const EXPORTER = imageOf(
  'deploy/hosted-trial/vps/monitor/compose.yaml',
  'prometheuscommunity/postgres-exporter',
);
const SQL = read('deploy/hosted-trial/vps/monitor/monitor-role.sql');
const FIRST = 'a'.repeat(48);
const SECOND = 'b'.repeat(48);
const BROWSE = 'c'.repeat(48);
const PGWEB = imageOf('deploy/hosted-trial/vps/monitor/compose.yaml', 'sosedoff/pgweb');

let network: StartedNetwork;
let db: StartedTestContainer;
let exporter: StartedTestContainer | undefined;
let pgweb: StartedTestContainer | undefined;

// As monitor.sh: the password as a psql variable on stdin, then the file.
async function applyRole(password: string) {
  const r = await db.exec([
    'sh',
    '-c',
    `printf '\\\\set pw %s\\n\\\\set browse_pw %s\\n' ${password} ${BROWSE} | cat - /tmp/role.sql | psql -X -q -v ON_ERROR_STOP=1 -U relay -d relay`,
  ]);
  expect(r.exitCode, r.output).toBe(0);
  return r.output;
}

// Over the network address, as the exporter connects: the image trusts loopback without a password.
async function asMonitor(password: string, sql: string, user = 'relay_monitor') {
  return db.exec(
    ['psql', '-X', '-h', 'relay-trial-postgres-1', '-U', user, '-d', 'relay', '-tAc', sql],
    { env: { PGPASSWORD: password } },
  );
}

beforeAll(async () => {
  network = await new Network().start();
  db = await new GenericContainer(POSTGRES)
    .withNetwork(network)
    .withNetworkAliases('relay-trial-postgres-1')
    .withEnvironment({ POSTGRES_USER: 'relay', POSTGRES_PASSWORD: 'relay', POSTGRES_DB: 'relay' })
    .withCopyContentToContainer([{ content: SQL, target: '/tmp/role.sql' }])
    .withWaitStrategy(Wait.forLogMessage(/database system is ready to accept connections/, 2))
    .start();
  const seed = await db.exec([
    'psql',
    '-U',
    'relay',
    '-d',
    'relay',
    '-c',
    // Row-level security as the workspace tables have it: no workspace set, no rows.
    "CREATE TABLE runs (id text, workspace_id text); INSERT INTO runs VALUES ('run_1', 'ws_1'); ALTER TABLE runs ENABLE ROW LEVEL SECURITY; CREATE POLICY ws ON runs USING (workspace_id = current_setting('relay.workspace_id', true));",
  ]);
  expect(seed.exitCode, seed.output).toBe(0);
}, 180_000);

afterAll(async () => {
  await exporter?.stop();
  await pgweb?.stop();
  await db.stop();
  await network.stop();
});

describe('REQ-800: the databases’ monitoring login', () => {
  it('REQ-800: makes relay_monitor with pg_monitor only, and it reads no table data', async () => {
    expect(await applyRole(FIRST)).not.toMatch(/NOTICE|ERROR/);
    const role = await db.exec([
      'psql',
      '-U',
      'relay',
      '-d',
      'relay',
      '-tAc',
      "SELECT rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolconnlimit, pg_has_role('relay_monitor', 'pg_monitor', 'member') FROM pg_roles WHERE rolname = 'relay_monitor'",
    ]);
    expect(role.output.trim()).toBe('f|f|f|f|3|t');
    const stats = await asMonitor(FIRST, 'SELECT count(*) > 0 FROM pg_stat_activity');
    expect(stats.output.trim()).toBe('t');
    const data = await asMonitor(FIRST, 'SELECT id FROM runs');
    expect(data.exitCode).not.toBe(0);
    expect(data.output).toMatch(/permission denied for table runs/);
  });

  it('REQ-800: running it again changes the password and nothing else', async () => {
    expect(await applyRole(SECOND)).not.toMatch(/NOTICE|ERROR/);
    expect((await asMonitor(FIRST, 'SELECT 1')).exitCode).not.toBe(0);
    expect((await asMonitor(SECOND, 'SELECT 1')).output.trim()).toBe('1');
  });

  it('REQ-800: postgres_exporter reports the database up as relay_monitor', async () => {
    exporter = await new GenericContainer(EXPORTER)
      .withNetwork(network)
      .withEnvironment({
        DATA_SOURCE_URI: 'relay-trial-postgres-1:5432/relay?sslmode=disable',
        DATA_SOURCE_USER: 'relay_monitor',
        DATA_SOURCE_PASS: SECOND,
      })
      .withExposedPorts(9187)
      .withWaitStrategy(Wait.forListeningPorts())
      .start();
    const metrics = await (
      await fetch(`http://${exporter.getHost()}:${String(exporter.getMappedPort(9187))}/metrics`)
    ).text();
    expect(metrics).toMatch(/^pg_up 1$/m);
    expect(metrics).toMatch(/^pg_stat_database_xact_commit\{datid="\d+",datname="relay"\} \d+/m);
  }, 120_000);

  it('REQ-800: relay_browse reads every row, past row-level security, and can’t write', async () => {
    const role = await db.exec([
      'psql',
      '-U',
      'relay',
      '-d',
      'relay',
      '-tAc',
      "SELECT rolsuper, rolcreaterole, rolbypassrls, rolconnlimit, pg_has_role('relay_browse', 'pg_read_all_data', 'member'), pg_has_role('relay_browse', 'pg_write_all_data', 'member') FROM pg_roles WHERE rolname = 'relay_browse'",
    ]);
    expect(role.output.trim()).toBe('f|f|t|2|t|f');
    expect((await asMonitor(BROWSE, 'SELECT id FROM runs', 'relay_browse')).output.trim()).toBe(
      'run_1',
    );
    expect(
      (await asMonitor(BROWSE, 'SHOW default_transaction_read_only', 'relay_browse')).output.trim(),
    ).toBe('on');
    // Even asking for a read-write transaction leaves it without the grant.
    const write = await asMonitor(
      BROWSE,
      "BEGIN READ WRITE; INSERT INTO runs VALUES ('run_2', 'ws_1'); COMMIT;",
      'relay_browse',
    );
    expect(write.output).toMatch(/permission denied for table runs/);
    expect(
      (await asMonitor(BROWSE, 'SELECT count(*) FROM runs', 'relay_browse')).output.trim(),
    ).toBe('1');
    // Turning its own read-only default off (a role may) still leaves no grant to write with,
    // and the next monitor.sh up puts the default back.
    const off = await asMonitor(
      BROWSE,
      'BEGIN READ WRITE; ALTER ROLE relay_browse SET default_transaction_read_only = off; COMMIT;',
      'relay_browse',
    );
    expect(off.exitCode, off.output).toBe(0);
    const update = await asMonitor(BROWSE, "UPDATE runs SET id = 'x'", 'relay_browse');
    expect(update.output).toMatch(/permission denied for table runs/);
    await applyRole(SECOND);
    expect(
      (await asMonitor(BROWSE, 'SHOW default_transaction_read_only', 'relay_browse')).output.trim(),
    ).toBe('on');
    const timeouts = await asMonitor(
      BROWSE,
      "SELECT current_setting('idle_in_transaction_session_timeout') || ' ' || current_setting('idle_session_timeout')",
      'relay_browse',
    );
    expect(timeouts.output.trim()).toBe('1min 10min');
  });

  it('REQ-800: pgweb under its prefix shows the rows and refuses a write', async () => {
    // The entrypoint and flags compose runs, so a flag this version rejects fails here too.
    const compose: unknown = parse(read('deploy/hosted-trial/vps/monitor/compose.yaml'));
    const service: unknown =
      typeof compose === 'object' && compose !== null
        ? Object.entries(compose).find(([k]) => k === 'services')?.[1]
        : undefined;
    const pgwebTrial: unknown =
      typeof service === 'object' && service !== null
        ? Object.entries(service).find(([k]) => k === 'pgweb-trial')?.[1]
        : undefined;
    const field = (key: string): string[] => {
      const v: unknown =
        typeof pgwebTrial === 'object' && pgwebTrial !== null
          ? Object.entries(pgwebTrial).find(([k]) => k === key)?.[1]
          : undefined;
      return Array.isArray(v) ? v.map((x: unknown) => String(x).replaceAll('$$', '$')) : [];
    };
    expect(field('command')).toContain('--query-timeout=30');
    pgweb = await new GenericContainer(PGWEB)
      .withNetwork(network)
      .withEntrypoint(field('entrypoint'))
      .withCommand(field('command'))
      .withEnvironment({
        PGWEB_URL_PREFIX: 'pgweb/trial',
        PGWEB_AUTH_USER: 'ops',
        PGWEB_AUTH_PASS: 'pgweb-test-password',
        PGWEB_DATABASE_URL: `postgres://relay_browse:${BROWSE}@relay-trial-postgres-1:5432/relay?sslmode=disable`,
      })
      .withExposedPorts(8081)
      .withWaitStrategy(Wait.forListeningPorts())
      .start();
    const base = `http://${pgweb.getHost()}:${String(pgweb.getMappedPort(8081))}/pgweb/trial`;
    const login = {
      Authorization: `Basic ${Buffer.from('ops:pgweb-test-password').toString('base64')}`,
    };
    // Anything on the stack's network reaches pgweb without Authelia; its own login stops it.
    expect(
      (
        await fetch(`${base}/api/query`, {
          method: 'POST',
          body: new URLSearchParams({ query: 'SELECT 1' }),
        })
      ).status,
    ).toBe(401);
    const rows = async (sql: string): Promise<unknown> => {
      const r = await fetch(`${base}/api/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...login },
        body: new URLSearchParams({ query: sql }),
      });
      const body: unknown = await r.json();
      return typeof body === 'object' && body !== null
        ? Object.entries(body).find(([k]) => k === 'rows')?.[1]
        : undefined;
    };
    const query = async (sql: string) =>
      (
        await fetch(`${base}/api/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...login },
          body: new URLSearchParams({ query: sql }),
        })
      ).text();
    expect((await fetch(`${base}/`, { headers: login })).status).toBe(200);
    expect(await query('SELECT id FROM runs')).toContain('run_1');
    expect(await query("INSERT INTO runs VALUES ('run_3', 'ws_1')")).toMatch(
      /read-only|permission denied/,
    );
    expect(await rows('SELECT count(*)::text AS n FROM runs')).toEqual([['1']]);
    // Locked: a signed-in visitor can't point it at another login, the database owner's included.
    const connect = await fetch(`${base}/api/connect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...login },
      body: new URLSearchParams({
        url: 'postgres://relay:relay@relay-trial-postgres-1:5432/relay?sslmode=disable',
      }),
    });
    expect(await connect.text()).toContain('Session is locked');
    expect(await query('SELECT current_user')).toContain('relay_browse');
  }, 120_000);
});
