// REQ-644: `pnpm bench:claim`. Times claimNext and claimBatch as the in-flight fleet grows (E-040).
// Since 0037 a leased job keeps its run_at, so the reclaim probe reads the heap row of every due
// leased job on each claim to check its expiry. One Postgres (the integration tests' image) is
// migrated and given a steady set of ready jobs; leased jobs with live leases are then added up to
// each size. At each size the real repository claims run in rolled-back transactions, so the data
// stays put, and one claim is EXPLAINed (ANALYZE, BUFFERS) for the reclaim probe's own numbers.
// It prints one row per size. Needs Docker; binds a free local port only.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpus, totalmem } from 'node:os';
import { writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import pg from 'pg';
import { createDb, createRepositories, migrate } from '@relay/db';

const IMAGE = 'pgvector/pgvector:0.8.7-pg16';

const argv = process.argv.slice(2);
const { values: opt } = parseArgs({
  args: argv[0] === '--' ? argv.slice(1) : argv,
  options: {
    leased: { type: 'string', default: '0,500,2000,10000' },
    ready: { type: 'string', default: '1000' },
    iterations: { type: 'string', default: '1000' },
    batch: { type: 'string', default: '10' },
    plans: { type: 'string', default: '200' },
    out: { type: 'string' },
  },
});

function fail(message) {
  console.error(`bench:claim: ${message}`);
  process.exit(2);
}
const count = (name, raw, min) => {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min)
    fail(`--${name} must be an integer >= ${String(min)}, got ${raw}`);
  return n;
};
const sizes = opt.leased.split(',').map((s) => count('leased', s.trim(), 0));
if (sizes.some((s, i) => i > 0 && s < sizes[i - 1])) fail('--leased must be ascending');
const ready = count('ready', opt.ready, 1);
const iterations = count('iterations', opt.iterations, 1);
const batch = count('batch', opt.batch, 1);
const plans = count('plans', opt.plans, 1);

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8' }).trim();

let container;
function removeContainer() {
  if (container === undefined) return;
  const id = container;
  container = undefined;
  try {
    docker('rm', '-f', id);
  } catch (err) {
    console.error(`bench:claim: could not remove container ${id}: ${String(err)}`);
  }
}
process.on('exit', removeContainer);
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(130));

async function startPostgres() {
  const password = randomBytes(12).toString('hex');
  container = docker(
    'run',
    '-d',
    '--rm',
    '-e',
    `POSTGRES_PASSWORD=${password}`,
    '-e',
    'POSTGRES_USER=relay',
    '-e',
    'POSTGRES_DB=relay',
    '-p',
    '127.0.0.1::5432',
    IMAGE,
  );
  const port = docker('port', container, '5432/tcp').split('\n')[0].split(':').pop();
  const url = `postgres://relay:${password}@127.0.0.1:${port}/relay`;
  for (let i = 0; i < 120; i++) {
    const c = new pg.Client({ connectionString: url });
    try {
      await c.connect();
      await c.query('SELECT 1');
      await c.end();
      return url;
    } catch {
      await c.end().catch(() => {});
      await sleep(500);
    }
  }
  fail('postgres did not start');
}

// Ready jobs due a second to a few minutes ago, on queued runs: the steady backlog every claim takes
// from. Rolled-back claims leave it as it is.
async function seedReady(client) {
  await client.query(`INSERT INTO workflows (id, name, status, definition)
    VALUES ('wf_bench', 'Bench', 'draft', '{"id":"wf_bench","name":"Bench","trigger":{"type":"manual"},"entry":"a","limits":{"max_steps":50},"nodes":[]}')`);
  await client.query(
    `INSERT INTO runs (id, workflow_id, definition_snapshot, status, trigger_type)
     SELECT 'run_ready' || g, 'wf_bench', '{}'::jsonb, 'queued', 'manual'
       FROM generate_series(1, $1::int) g`,
    [ready],
  );
  await client.query(
    `INSERT INTO jobs (run_id, state, run_at)
     SELECT 'run_ready' || g, 'ready', now() - interval '1 second' - g * interval '100 milliseconds'
       FROM generate_series(1, $1::int) g`,
    [ready],
  );
}

// In-flight runs as a claim leaves them since 0037: leased, a live lease, and the run_at they were
// claimed with, so every one is due and the reclaim probe's index returns it.
async function seedLeased(client, from, to) {
  if (to < from) return;
  await client.query(
    `INSERT INTO runs (id, workflow_id, definition_snapshot, status, trigger_type, started_at)
     SELECT 'run_live' || g, 'wf_bench', '{}'::jsonb, 'running', 'manual', now()
       FROM generate_series($1::int, $2::int) g`,
    [from, to],
  );
  await client.query(
    `INSERT INTO jobs (run_id, state, run_at, lease_owner, lease_expires_at, claims, lease_version)
     SELECT 'run_live' || g, 'leased', now() - (g % 600) * interval '1 second', 'bench',
            now() + interval '1 hour', 1, 1
       FROM generate_series($1::int, $2::int) g`,
    [from, to],
  );
}

// Nearest rank.
function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}
const ms = (v) => (v === null ? null : Number(v.toFixed(3)));

class RolledBack extends Error {}

// A rolled-back claim leaves a dead version of each row it leased in jobs_leased_run_at_idx, and a
// bitmap scan of that index never marks them dead, so without vacuum they pile up at a rate no
// committed fleet reaches. 0037 has autovacuum run on jobs at 50 + 1% dead rows: this vacuums
// (untimed) once the rolled-back rows reach that.
let admin;
let deadSinceVacuum = 0;
let vacuumAt = 50;
async function rolledBack(rows) {
  deadSinceVacuum += rows;
  if (deadSinceVacuum < vacuumAt) return;
  await admin.query('VACUUM jobs');
  deadSinceVacuum = 0;
}

// Runs one repository claim in a transaction that rolls back. Returns the claim statement's own
// duration (the one with SKIP LOCKED, as Kysely timed it), the call's, and the SQL it sent.
async function claimOnce(pool, call) {
  const seen = [];
  const db = createDb(pool, {
    log: (event) => {
      if (event.level === 'query') seen.push(event);
    },
  });
  let callMs = 0;
  let claimed = 0;
  await db
    .transaction()
    .execute(async (trx) => {
      const t0 = performance.now();
      claimed = await call(createRepositories(trx).jobs);
      callMs = performance.now() - t0;
      throw new RolledBack();
    })
    .catch((err) => {
      if (!(err instanceof RolledBack)) throw err;
    });
  const stmt = seen.find((e) => e.query.sql.includes('SKIP LOCKED'));
  if (stmt === undefined) fail('the claim sent no SKIP LOCKED statement');
  await rolledBack(claimed);
  return { statementMs: stmt.queryDurationMillis, callMs, claimed, query: stmt.query };
}

async function timeClaims(pool, call) {
  for (let i = 0; i < Math.min(50, iterations); i++) await claimOnce(pool, call);
  const statement = [];
  const whole = [];
  let claimed = 0;
  let query;
  for (let i = 0; i < iterations; i++) {
    const r = await claimOnce(pool, call);
    statement.push(r.statementMs);
    whole.push(r.callMs);
    claimed += r.claimed;
    query = r.query;
  }
  statement.sort((a, b) => a - b);
  whole.sort((a, b) => a - b);
  return {
    statement_ms: {
      p50: ms(percentile(statement, 50)),
      p95: ms(percentile(statement, 95)),
      p99: ms(percentile(statement, 99)),
    },
    call_ms: {
      p50: ms(percentile(whole, 50)),
      p95: ms(percentile(whole, 95)),
      p99: ms(percentile(whole, 99)),
    },
    claimed_per_call: claimed / iterations,
    query,
  };
}

const nodes = (n) => [n, ...(n.Plans ?? []).flatMap(nodes)];

// The claim's plan, rolled back; the reclaim probe is the CTE named expired. Server-side times
// over `plans` runs, free of the client round trip; buffers and row counts from the last one.
async function explain(pool, query) {
  const client = await pool.connect();
  const exec = [];
  const probeMs = [];
  let last;
  try {
    for (let i = 0; i < plans; i++) {
      await client.query('BEGIN');
      const res = await client.query(`EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${query.sql}`, [
        ...query.parameters,
      ]);
      await client.query('ROLLBACK');
      const plan = res.rows[0]['QUERY PLAN'][0];
      await rolledBack(nodes(plan.Plan)[0]['Actual Rows']);
      const probe = nodes(plan.Plan).find((n) => n['Subplan Name'] === 'CTE expired');
      if (probe === undefined) fail('the claim plan has no CTE expired');
      exec.push(plan['Execution Time']);
      probeMs.push(probe['Actual Total Time']);
      last = { plan, probe };
    }
  } finally {
    await client.query('ROLLBACK').catch(() => {});
    client.release();
  }
  exec.sort((a, b) => a - b);
  probeMs.sort((a, b) => a - b);
  const { plan, probe } = last;
  const scan = nodes(probe).find((n) => n['Index Name'] === 'jobs_leased_run_at_idx');
  return {
    execution_ms: {
      p50: ms(percentile(exec, 50)),
      p95: ms(percentile(exec, 95)),
      p99: ms(percentile(exec, 99)),
    },
    probe_ms: {
      p50: ms(percentile(probeMs, 50)),
      p95: ms(percentile(probeMs, 95)),
      p99: ms(percentile(probeMs, 99)),
    },
    probe_shape: nodes(probe)
      .map((n) => n['Node Type'])
      .join(' > '),
    probe_rows_scanned:
      scan === undefined ? null : scan['Actual Rows'] + (scan['Rows Removed by Filter'] ?? 0),
    // The run lookup runs only for expired candidates; a loop per leased job would show here.
    probe_run_lookups:
      nodes(probe).find((n) => n['Relation Name'] === 'runs')?.['Actual Loops'] ?? 0,
    probe_shared_hit: probe['Shared Hit Blocks'],
    probe_shared_read: probe['Shared Read Blocks'],
    claim_shared_hit: plan.Plan['Shared Hit Blocks'],
  };
}

const commit = (() => {
  try {
    return execFileSync('git', ['rev-parse', '--short=8', 'HEAD'], { encoding: 'utf8' }).trim();
  } catch {
    return null;
  }
})();
const meta = {
  commit,
  date: new Date().toISOString(),
  args: argv,
  host: { cpus: cpus().length, memory_gb: Math.round(totalmem() / 2 ** 30) },
};
const results = [];
// Written after every size, so a later failure keeps the earlier numbers.
const save = () => {
  if (opt.out) writeFileSync(opt.out, JSON.stringify({ ...meta, results }, null, 2));
};

const url = await startPostgres();
await migrate({ databaseUrl: url, log: () => {} });
admin = new pg.Client({ connectionString: url });
await admin.connect();
const pool = new pg.Pool({ connectionString: url, max: 1 });
try {
  meta.postgres = (await admin.query('SHOW server_version')).rows[0].server_version;
  await seedReady(admin);
  let seeded = 0;
  for (const size of sizes) {
    console.error(`bench:claim: ${String(size)} leased ...`);
    await seedLeased(admin, seeded + 1, size);
    seeded = size;
    // Each size starts from a vacuumed table, so dead versions from the last size's rolled-back
    // claims don't count against this one.
    await admin.query('VACUUM ANALYZE jobs, runs');
    deadSinceVacuum = 0;
    vacuumAt = 50 + Math.floor(0.01 * (ready + size));
    const next = await timeClaims(pool, async (jobs) =>
      (await jobs.claimNext('w-bench', 30_000)) === null ? 0 : 1,
    );
    const many = await timeClaims(
      pool,
      async (jobs) => (await jobs.claimBatch('w-bench', 30_000, batch)).length,
    );
    const r = {
      leased: size,
      ready,
      claim_next: { ...next, query: undefined, plan: await explain(pool, next.query) },
      claim_batch: { ...many, query: undefined, plan: await explain(pool, many.query) },
    };
    console.error(JSON.stringify(r));
    results.push(r);
    save();
  }
} finally {
  await pool.end().catch(() => {});
  await admin.end().catch(() => {});
  removeContainer();
}

const header = `| leased | claimNext server p50/p95/p99 ms | claimBatch(${String(batch)}) server p50/p95/p99 ms | probe p50/p95 ms (next) | probe rows | probe buffers hit | claimNext client p95 ms | claimBatch client p95 ms |`;
const tri = (t) => `${String(t.p50)}/${String(t.p95)}/${String(t.p99)}`;
const rows = results.map(
  (r) =>
    `| ${String(r.leased)} | ${tri(r.claim_next.plan.execution_ms)} | ${tri(r.claim_batch.plan.execution_ms)} | ${String(r.claim_next.plan.probe_ms.p50)}/${String(r.claim_next.plan.probe_ms.p95)} | ${String(r.claim_next.plan.probe_rows_scanned)} | ${String(r.claim_next.plan.probe_shared_hit)} | ${String(r.claim_next.statement_ms.p95)} | ${String(r.claim_batch.statement_ms.p95)} |`,
);
console.log([header, `|${'---|'.repeat(8)}`, ...rows].join('\n'));
