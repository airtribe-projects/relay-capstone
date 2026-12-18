import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

const read = (path: string): string =>
  readFileSync(new URL(`../../../${path}`, import.meta.url), 'utf8');

/** The package.json scripts GitHub CI's check job runs, in order. */
function ciYmlScripts(): string[] {
  return (
    [...read('.github/workflows/ci.yml').matchAll(/^\s*(?:- )?run: pnpm (?:run )?([\w:]+)/gm)]
      .map((m) => m[1] ?? '')
      // `pnpm exec` runs a tool (vitest for the fast tier, REQ-802, and playwright), not a script.
      .filter((s) => s !== 'install' && s !== 'exec')
  );
}

/** The scripts ci-local.sh runs: the required loop plus each `pnpm run --silent <name>`. */
function ciLocalScripts(): string[] {
  const text = read('scripts/ci-local.sh');
  const loop = /^for s in ([\w: ]+); do/m.exec(text)?.[1]?.split(' ') ?? [];
  const single = [...text.matchAll(/pnpm run --silent ([\w:]+)/g)].map((m) => m[1] ?? '');
  return [...loop, ...single.filter((s) => s !== '"$s"')];
}

describe('ci parity', () => {
  it('REQ-276: both fail on a high or critical advisory in production dependencies', () => {
    expect(read('package.json')).toContain('"audit:prod": "pnpm audit --prod --audit-level high"');
    expect(ciYmlScripts()).toContain('audit:prod');
    expect(ciLocalScripts()).toContain('audit:prod');
    // GitHub runs it straight after install, before anything is built.
    expect(ciYmlScripts().indexOf('audit:prod')).toBeLessThan(ciYmlScripts().indexOf('build'));
  });

  it('D-176: ci.yml and ci-local.sh run the same package scripts, build included', () => {
    expect(new Set(ciYmlScripts())).toEqual(new Set(ciLocalScripts()));
    expect(ciYmlScripts()).toContain('build');
  });

  it('D-176: both build before they test, so tests see a fresh build', () => {
    for (const order of [ciYmlScripts(), ciLocalScripts()])
      expect(order.indexOf('build')).toBeLessThan(order.indexOf('test:coverage'));
  });

  it('D-264: both run the suite under the coverage floor, not bare', () => {
    for (const order of [ciYmlScripts(), ciLocalScripts()]) {
      expect(order).toContain('test:coverage');
      expect(order).not.toContain('test');
    }
  });
});

describe('graded gate', () => {
  it('REQ-200: pnpm gate:graded runs the graded suite, the stack with smoke and duplication check, then the live drills', () => {
    const pkg = read('package.json');
    expect(pkg).toContain('"gate:graded": "bash scripts/gate-graded.sh"');
    const gate = read('scripts/gate-graded.sh');
    const order = [
      'pnpm run --silent test:graded',
      'step "build images" build_images',
      'scripts/verify-stack.sh --no-build',
      'node scripts/gate-drills.mjs',
    ].map((s) => gate.indexOf(s));
    expect(order.every((i) => i > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // A fresh volume, as a grader starts, and dropped again whatever happens.
    expect(gate.indexOf('step "fresh volume" teardown')).toBeLessThan(
      gate.indexOf('step "build images"'),
    );
    expect(gate).toContain('trap on_exit EXIT');
    expect(gate).toContain('cat "$summary"');
    expect(read('scripts/verify-stack.sh')).toContain('smoke_test.py');
    expect(read('scripts/verify-stack.sh')).toContain('duplication_check.py');
  });

  it('REQ-200: the live drills kill the worker during the delay and run two workers over 20 runs, checking duplicates', () => {
    const drills = read('scripts/gate-drills.mjs');
    expect(drills).toContain("compose('kill', '-s', 'SIGKILL', 'worker')");
    expect(drills).toContain("'--scale', 'worker=2'");
    expect(drills).toMatch(/resume_at moved/);
    expect(drills).toMatch(/check\.executed !== 3/);
    expect(drills).toMatch(/check\.executed !== 26/);
    expect(drills).toContain("if (results.some((r) => r.startsWith('FAIL'))) process.exit(1);");
  });

  it('REQ-200, D-270: ci:local runs the gate after the full suite and skips its suite step', () => {
    const local = read('scripts/ci-local.sh');
    const suite = local.indexOf('test:coverage');
    const gate = local.indexOf('bash scripts/gate-graded.sh --skip-suite');
    expect(suite).toBeGreaterThan(0);
    expect(gate).toBeGreaterThan(suite);
    // Not in ci.yml (D-270), so the parity check above can't see it as a pnpm script.
    expect(read('.github/workflows/ci.yml')).not.toContain('gate-graded');
  });
});

describe('browser tests', () => {
  it('REQ-398: GitHub CI keeps the console screenshots its browser run took as an artifact', () => {
    const yml = read('.github/workflows/ci.yml');
    const browser = /- run: pnpm test:browser\n\s+env:\n\s+RELAY_SHOTS_OUT: (.+)\n/.exec(yml);
    expect(browser?.[1]).toBe('${{ runner.temp }}/console-shots');
    const upload =
      /- uses: actions\/upload-artifact@([0-9a-f]{40}) # v[\d.]+\n([\s\S]*?)(?:\n\s+- |\n*$)/.exec(
        yml.slice(browser?.index ?? 0),
      );
    expect(upload?.[2]).toContain('name: console-shots');
    expect(upload?.[2]).toContain('path: ${{ runner.temp }}/console-shots/');
    // Also after a failed browser run, when the screens matter most.
    expect(upload?.[2]).toContain('if: ${{ !cancelled() }}');
    expect(read('test/browser/console-shots.browser.test.ts')).toContain(
      "process.env['RELAY_SHOTS_OUT']",
    );
  });

  it('REQ-203b, D-281: both gates run the browser project after the build; pnpm test and graded never load it', async () => {
    for (const order of [ciYmlScripts(), ciLocalScripts()])
      expect(order.indexOf('test:browser')).toBeGreaterThan(order.indexOf('build'));
    expect(read('package.json')).toContain(
      '"test:browser": "vitest run --mode browser --project root:browser"',
    );
    // ci.yml installs the browser before it runs them.
    const yml = read('.github/workflows/ci.yml');
    expect(yml.indexOf('playwright install --with-deps chromium')).toBeGreaterThan(0);
    expect(yml.indexOf('playwright install')).toBeLessThan(yml.indexOf('run: pnpm test:browser'));
    const { default: config } = await import('../../../vitest.config.js');
    const names = (mode: string) =>
      (config({ mode, command: 'serve' }).test?.projects ?? []).flatMap((p) =>
        typeof p === 'object' && 'test' in p && p.test.name !== undefined ? [p.test.name] : [],
      );
    for (const mode of ['test', 'graded']) expect(names(mode)).not.toContain('root:browser');
    expect(names('browser')).toContain('root:browser');
  });
});

describe('browser job (D-3331)', () => {
  const record = (v: unknown): Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v) ? { ...v } : {};
  const jobs = () => record(record(parse(read('.github/workflows/ci.yml')))['jobs']);
  const job = (name: string) => record(jobs()[name]);
  const runs = (j: Record<string, unknown>) =>
    (Array.isArray(j['steps']) ? Array.from<unknown>(j['steps']) : []).map(record).map((s) => {
      const v = s['run'] ?? s['uses'];
      return typeof v === 'string' ? v : '';
    });

  it('D-3331, D-3620: the browser tests run in their own job beside the check job and the test shards, each under its own limit', () => {
    const check = job('check');
    const test = job('test');
    const browser = job('browser');
    expect(runs(check).some((r) => r.startsWith('pnpm test:coverage'))).toBe(false);
    expect(runs(test).some((r) => r.startsWith('pnpm test:coverage --shard='))).toBe(true);
    for (const j of [check, test]) expect(runs(j)).not.toContain('pnpm test:browser');
    expect(runs(browser)).toEqual(
      expect.arrayContaining(['pnpm install --frozen-lockfile', 'pnpm build', 'pnpm test:browser']),
    );
    // Beside, not after: each waits only for the seconds-long scope job (REQ-802).
    expect(browser['needs']).toBe('scope');
    expect(test['needs']).toBe('scope');
    expect(check['needs']).toBeUndefined();
    for (const j of [check, test, browser]) expect(j['timeout-minutes']).toBe(30);
    // The browser tests use the same Postgres service and env as the suite.
    expect(browser['services']).toEqual(test['services']);
    expect(browser['env']).toEqual(test['env']);
  });

  it('D-3620: four shards each write a blob report, and one job merges them under the coverage floor', () => {
    const test = job('test');
    expect(test['strategy']).toEqual({ 'fail-fast': false, matrix: { shard: [1, 2, 3, 4] } });
    const shard = runs(test).find((r) => r.startsWith('pnpm test:coverage --shard='));
    expect(shard).toContain('--shard=${{ matrix.shard }}/4');
    expect(shard).toContain('--reporter=blob');
    const coverage = job('coverage');
    expect(coverage['needs']).toEqual(['scope', 'test']);
    // The merge keeps the floors on; only the shards turn them off.
    expect(runs(coverage)).toContain('pnpm test:coverage --merge-reports=.vitest/blob');
  });

  it('D-3331: Chromium is cached by the pinned Playwright version, and a cache hit still installs its system packages', () => {
    const steps = runs(job('browser'));
    const cache = steps.findIndex((s) => s.startsWith('actions/cache@'));
    expect(steps[cache]).toMatch(/^actions\/cache@[0-9a-f]{40}$/);
    expect(cache).toBeLessThan(steps.indexOf('pnpm test:browser'));
    const yml = read('.github/workflows/ci.yml');
    expect(yml).toContain('path: ~/.cache/ms-playwright');
    expect(yml).toContain(
      'key: playwright-${{ runner.os }}-${{ steps.playwright.outputs.version }}',
    );
    expect(yml).toContain("if: steps.playwright-cache.outputs.cache-hit != 'true'");
    expect(yml).toContain('pnpm exec playwright install-deps chromium');
  });
});

describe('graded gate failure handling', () => {
  const repo = fileURLToPath(new URL('../../..', import.meta.url));
  // Stubs on PATH record each call; FAIL_ON names the command that exits 1.
  function runGate(failOn: string): { code: number | null; out: string; calls: string } {
    const bin = mkdtempSync(join(tmpdir(), 'relay-gate-stub-'));
    try {
      const log = join(bin, 'calls.log');
      for (const cmd of ['docker', 'curl', 'python3', 'node']) {
        const stub = join(bin, cmd);
        writeFileSync(
          stub,
          `#!/usr/bin/env bash\necho "${cmd} $*" >> "${log}"\n[[ "${cmd} $*" == *"$FAIL_ON"* ]] && exit 1\nexit 0\n`,
        );
        chmodSync(stub, 0o755);
      }
      writeFileSync(log, '');
      const r = spawnSync('bash', ['scripts/gate-graded.sh', '--skip-suite'], {
        cwd: repo,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${bin}:${process.env['PATH'] ?? ''}`,
          RELAY_DEMO_TOKEN: 't'.repeat(43),
          FAIL_ON: failOn,
        },
      });
      return { code: r.status, out: r.stdout + r.stderr, calls: readFileSync(log, 'utf8') };
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  }

  it('REQ-200: a failed build skips the stack and drills, exits 1, and still drops the stack', () => {
    const r = runGate('docker build');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/FAIL {2}build images/);
    expect(r.out).toMatch(/skip {2}stack, smoke and duplication check/);
    expect(r.out).toMatch(/skip {2}live drills/);
    expect(r.out).toMatch(/gate:graded FAILED/);
    expect(r.calls).not.toMatch(/docker compose up/);
    // The EXIT trap's down -v runs last, whatever failed.
    expect(r.calls.trim().split('\n').at(-1)).toBe('docker compose down -v');
  });

  it("REQ-200, D-270: the gate runs as its own compose project, never the developer's relay stack", () => {
    expect(read('scripts/gate-graded.sh')).toMatch(/^export COMPOSE_PROJECT_NAME=relay-gate$/m);
  });
});

describe('graded gate teardown and drill skips', () => {
  const repo = fileURLToPath(new URL('../../..', import.meta.url));
  /**
   * A docker stub good enough for an all-green gate: it answers check-image's questions, logs
   * every call, and fails the Nth `compose down -v` (FAIL_DOWN_AT, or `all`).
   */
  function runGate(failDownAt: string): { code: number | null; out: string; calls: string[] } {
    const bin = mkdtempSync(join(tmpdir(), 'relay-gate-down-'));
    try {
      const log = join(bin, 'calls.log');
      const downs = join(bin, 'downs');
      writeFileSync(log, '');
      writeFileSync(downs, '0');
      writeFileSync(
        join(bin, 'docker'),
        `#!/usr/bin/env bash
echo "docker $*" >> "${log}"
if [[ "$*" == "compose down -v" ]]; then
  n=$(( $(cat "${downs}") + 1 )); echo "$n" > "${downs}"
  if [[ "$FAIL_DOWN_AT" == all || "$FAIL_DOWN_AT" == "$n" ]]; then
    echo "Error response from daemon: volume is in use" >&2; exit 1
  fi
fi
case "$*" in
  *"--format {{json .Config.Cmd}}"*) echo '["node","dist/main.js"]' ;;
  *"id -un"*) echo node ;;
  *"--format {{.State.ExitCode}}"*) echo 0 ;;
esac
exit 0
`,
      );
      chmodSync(join(bin, 'docker'), 0o755);
      for (const cmd of ['curl', 'python3', 'node']) {
        writeFileSync(
          join(bin, cmd),
          `#!/usr/bin/env bash\necho "${cmd} $*" >> "${log}"\nexit 0\n`,
        );
        chmodSync(join(bin, cmd), 0o755);
      }
      const r = spawnSync('bash', ['scripts/gate-graded.sh', '--skip-suite'], {
        cwd: repo,
        encoding: 'utf8',
        timeout: 90_000,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env['PATH'] ?? ''}`,
          RELAY_DEMO_TOKEN: 't'.repeat(43),
          FAIL_DOWN_AT: failDownAt,
        },
      });
      return {
        code: r.status,
        out: r.stdout + r.stderr,
        calls: readFileSync(log, 'utf8').trim().split('\n'),
      };
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  }

  it('REQ-200: with every stub green the gate passes and drops the stack once at the end', () => {
    const r = runGate('none');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/pass {2}live drills/);
    expect(r.out).toMatch(/pass {2}drop the stack/);
    expect(r.calls.filter((c) => c === 'docker compose down -v')).toHaveLength(2);
  });

  it('REQ-200: a failed pre-run teardown fails the gate before anything runs on the stale volume', () => {
    const r = runGate('1');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/FAIL {2}fresh volume/);
    expect(r.out).toMatch(/skip {2}build images/);
    expect(r.out).toContain('volume is in use');
    expect(r.calls.some((c) => c.startsWith('docker build') || c.includes('compose up'))).toBe(
      false,
    );
  });

  it('REQ-200: a failed final teardown turns a passing gate into exit 1 and prints the error', () => {
    const r = runGate('2');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/pass {2}live drills/);
    expect(r.out).toMatch(/FAIL {2}drop the stack/);
    expect(r.out).toContain('docker compose down -v failed: Error response from daemon');
    expect(r.out).toMatch(/gate:graded FAILED/);
    expect(r.out).not.toMatch(/gate:graded passed/);
  });

  it('REQ-200: once a live drill fails, the later drills are skipped, not run on that stack', () => {
    const bin = mkdtempSync(join(tmpdir(), 'relay-drill-stub-'));
    try {
      const log = join(bin, 'calls.log');
      writeFileSync(log, '');
      writeFileSync(
        join(bin, 'docker'),
        `#!/usr/bin/env bash\necho "docker $*" >> "${log}"\nexit 0\n`,
      );
      chmodSync(join(bin, 'docker'), 0o755);
      // Nothing listens on port 9, so the first drill's world reset fails at once.
      const r = spawnSync(process.execPath, ['scripts/gate-drills.mjs'], {
        cwd: repo,
        encoding: 'utf8',
        timeout: 60_000,
        env: {
          ...process.env,
          PATH: `${bin}:${process.env['PATH'] ?? ''}`,
          RELAY_DEMO_TOKEN: 't'.repeat(43),
          RELAY_API_URL: 'http://127.0.0.1:9',
          MOCK_WORLD_URL: 'http://127.0.0.1:9',
          RELAY_GATE_SUMMARY: '',
        },
      });
      expect(r.status).toBe(1);
      expect(r.stdout).toMatch(/FAIL {2}kill -9 during pack_delay/);
      expect(r.stdout).toMatch(/skip {2}two workers, 20 runs/);
      expect(readFileSync(log, 'utf8')).not.toContain('--scale');
    } finally {
      rmSync(bin, { recursive: true, force: true });
    }
  });
});

describe('test tiers (REQ-802, D-3621)', () => {
  const record = (v: unknown): Record<string, unknown> =>
    typeof v === 'object' && v !== null && !Array.isArray(v) ? { ...v } : {};
  const wf = () => record(parse(read('.github/workflows/ci.yml')));
  const job = (name: string) => record(record(wf()['jobs'])[name]);
  const steps = (name: string) => {
    const list = job(name)['steps'];
    return (Array.isArray(list) ? Array.from<unknown>(list) : []).map(record);
  };
  const run = (s: Record<string, unknown> | undefined): string =>
    typeof s?.['run'] === 'string' ? s['run'] : '';
  const stepRunning = (name: string, prefix: string) =>
    steps(name).find((s) => run(s).startsWith(prefix));

  it('REQ-802: pull requests, main pushes, manual runs and callers all start ci.yml', () => {
    const on = record(wf()['on']);
    expect(Object.keys(on).sort()).toEqual([
      'pull_request',
      'push',
      'workflow_call',
      'workflow_dispatch',
    ]);
    expect(record(on['push'])['branches']).toEqual(['main']);
    expect(record(on['pull_request'])['paths-ignore']).toEqual(['**/*.md', 'docs/**']);
    // Main pushes skip the same docs, except Markdown the trial images hold (REQ-804).
    expect(record(on['push'])['paths']).toEqual([
      '**',
      '!**/*.md',
      '!docs/**',
      'apps/**',
      'packages/**',
      'templates/**',
      'pack/**',
      'deploy/hosted-trial/**',
      'THIRD_PARTY_NOTICES.md',
    ]);
  });

  it('REQ-802: only a pull request asks ci-scope.mjs; every other event runs the whole suite', () => {
    const scope = run(steps('scope').find((s) => s['id'] === 'scope'));
    expect(scope).toMatch(/^set -o pipefail\n/);
    expect(scope).toContain('if [[ "$EVENT" == pull_request ]]; then');
    expect(scope).toContain('node scripts/ci-scope.mjs "origin/$PR_BASE"');
    expect(scope).toMatch(/else\n\s+printf 'full=true\\nprojects=\\nbrowser=true/);
  });

  it('REQ-802: a full run keeps the coverage floor; a fast run runs the scoped projects without coverage', () => {
    expect(stepRunning('test', 'pnpm test:coverage --shard=')?.['if']).toBe(
      "needs.scope.outputs.full == 'true'",
    );
    const fast = steps('test').find((s) => run(s).includes('pnpm exec vitest'));
    expect(fast?.['if']).toBe("needs.scope.outputs.full != 'true'");
    expect(run(fast)).toMatch(/^set -f; pnpm exec vitest run --shard=/);
    expect(run(fast)).toContain('$PROJECTS');
    expect(record(fast?.['env'])['PROJECTS']).toBe('${{ needs.scope.outputs.projects }}');
    expect(stepRunning('coverage', 'pnpm test:coverage --merge-reports')?.['if']).toBe(
      "needs.scope.outputs.full == 'true'",
    );
    expect(job('browser')['if']).toBe("needs.scope.outputs.browser == 'true'");
  });

  it('REQ-802: the nightly workflow runs the whole of ci.yml beside the graded gate', () => {
    const jobs = record(record(parse(read('.github/workflows/nightly-drills.yml')))['jobs']);
    expect(record(jobs['suite'])['uses']).toBe('./.github/workflows/ci.yml');
    const gate = record(jobs['gate']);
    const runs = (Array.isArray(gate['steps']) ? Array.from<unknown>(gate['steps']) : [])
      .map((x) => run(record(x)))
      .join('\n');
    expect(runs).toContain('pnpm gate:graded');
  });
});
