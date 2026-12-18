import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { affected, readWorkspaces, scope } from '../../../scripts/ci-scope.mjs';

// REQ-802, D-3621: a pull request runs the tests its change can reach; the core gets everything.

const ROOT = ['root:int', 'root:e2e', 'root:adversarial'];
const repo = fileURLToPath(new URL('../../../', import.meta.url));

const ws = [
  { dir: 'packages/contract', name: '@relay/contract', project: 'contract', deps: [] },
  { dir: 'packages/clients', name: '@relay/clients', project: 'clients', deps: [] },
  {
    dir: 'apps/api',
    name: '@relay/api',
    project: 'api',
    deps: ['@relay/contract', '@relay/clients'],
  },
  { dir: 'apps/console', name: '@relay/console', project: 'console', deps: ['@relay/contract'] },
  { dir: 'apps/cli', name: '@relay/cli', project: 'cli', deps: ['@relay/api'] },
];

describe('ci-scope', () => {
  it('REQ-802: a console-only change runs every unit project, the console int and e2e projects, and the browser tests', () => {
    expect(scope(['apps/console/src/routes/runs.tsx'], ws)).toEqual({
      full: false,
      projects: ['*:unit', ...ROOT, 'console:int', 'console:e2e'],
      browser: true,
      reason: '',
    });
  });

  it('REQ-802: a shared package brings in every workspace that depends on it, transitively', () => {
    expect(affected(['packages/clients/src/http.ts'], ws)).toEqual([
      'apps/api',
      'apps/cli',
      'packages/clients',
    ]);
    const s = scope(['packages/contract/src/index.ts'], ws);
    expect(s.full).toBe(false);
    expect(s.projects).toEqual(
      expect.arrayContaining(['api:int', 'cli:e2e', 'console:int', 'contract:int']),
    );
    expect(s.projects).not.toContain('clients:int');
  });

  it('REQ-802: an api change runs the browser tests too, since they drive the console against it', () => {
    expect(scope(['apps/api/src/routes/runs-routes.ts'], ws).browser).toBe(true);
    expect(scope(['packages/clients/src/http.ts'], ws).browser).toBe(true);
  });

  it('REQ-802: a docs or root unit-test change runs only the unit projects and the small cross-app root projects', () => {
    expect(scope(['docs/RUNBOOK.md', 'test/unit/tooling/x.test.ts'], ws)).toEqual({
      full: false,
      projects: ['*:unit', ...ROOT],
      browser: false,
      reason: '',
    });
  });

  it.each([
    'packages/engine/src/runner.ts',
    'packages/db/migrations/0233_x.sql',
    'apps/worker/src/main.ts',
    'apps/api/src/services/approval-service.ts',
    'apps/api/src/lib/idempotency-key.ts',
    'apps/api/src/routes/webhook-routes.ts',
    'apps/api/src/services/secret-service.ts',
    'test/harness/postgres-global-setup.ts',
    'test/e2e/kill.e2e.test.ts',
    'test/adversarial/injection.test.ts',
    'pack/docs/API_CONTRACT.md',
    'deploy/hosted-trial/vps/deploy.sh',
    'ops/prometheus/rules.yml',
    'examples/support-triage/workflow.json',
    'compose.multi.yaml',
    'packages/db/src/repositories/lease-repository.ts',
    '.github/workflows/ci.yml',
    'scripts/ci-scope.mjs',
    'scripts/gate-drills.mjs',
    'vitest.config.ts',
    'pnpm-lock.yaml',
    'package.json',
    'tsconfig.base.json',
  ])('REQ-802: a change to %s runs the whole suite', (file) => {
    const s = scope(['apps/console/src/a.tsx', file], ws);
    expect(s).toMatchObject({ full: true, projects: [], browser: true });
    expect(s.reason).toBe(`${file} changed`);
  });

  it('REQ-802: a release file is not mistaken for a lease change', () => {
    expect(scope(['scripts/release-notes.mjs'], ws).full).toBe(false);
  });

  it('REQ-802: every project a fast run names is one vitest.config.ts builds', async () => {
    const { default: config } = await import('../../../vitest.config.js');
    const names = new Set(
      (config({ mode: 'test', command: 'serve' }).test?.projects ?? []).flatMap((p) =>
        typeof p === 'object' && 'test' in p && p.test.name !== undefined ? [p.test.name] : [],
      ),
    );
    const real = readWorkspaces(repo);
    const files = real
      .map((w) => `${w.dir}/src/index.ts`)
      .filter((f) => !/engine|db|worker/.test(f));
    const { projects } = scope(files, real);
    expect(projects.length).toBeGreaterThan(10);
    for (const p of projects.filter((x) => x !== '*:unit')) expect(names, p).toContain(p);
  });

  it('REQ-802: the CLI sees the old path of a renamed file, so moving code out of the engine runs everything', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-ci-scope-'));
    try {
      const git = (...args: string[]) =>
        execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
          cwd: dir,
          encoding: 'utf8',
        });
      git('init', '-q', '-b', 'main');
      mkdirSync(join(dir, 'packages/engine/src'), { recursive: true });
      mkdirSync(join(dir, 'packages/platform'), { recursive: true });
      writeFileSync(join(dir, 'packages/engine/src/x.ts'), 'export const x = 1;\n'.repeat(20));
      git('add', '.');
      git('commit', '-q', '-m', 'base');
      git('checkout', '-q', '-b', 'pr');
      git('mv', 'packages/engine/src/x.ts', 'packages/platform/x.ts');
      git('commit', '-q', '-m', 'move');
      const out = execFileSync(process.execPath, [join(repo, 'scripts/ci-scope.mjs'), 'main'], {
        cwd: dir,
        encoding: 'utf8',
      });
      expect(out).toContain('full=true');
      expect(out).toContain('reason=packages/engine/src/x.ts changed');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('REQ-802: pnpm ci:local still runs the whole suite under the coverage floor, unscoped', () => {
    const local = readFileSync(join(repo, 'scripts/ci-local.sh'), 'utf8');
    expect(local).toMatch(/^for s in .*\btest:coverage\b.*; do/m);
    expect(local).not.toContain('ci-scope');
    expect(local).not.toMatch(/--project|--shard/);
    expect(readFileSync(join(repo, 'package.json'), 'utf8')).toContain(
      '"test:coverage": "vitest run --coverage.enabled"',
    );
  });
});
