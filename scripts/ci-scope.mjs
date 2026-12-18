// Which tests a pull request's CI run needs (D-3621). Prints GitHub step outputs:
//   full=true|false     the whole suite with the coverage floor, as main pushes and nightly run
//   projects=<args>     for a fast run: every unit project, the root int, e2e and adversarial
//                       projects, and int and e2e of the changed workspaces and their dependents
//   browser=true|false  whether the console's browser tests run
//   reason=<text>       why the run is full, for the log
// Usage: node scripts/ci-scope.mjs <base-ref>   (changed files are base...HEAD)
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

// A change here runs everything: the durable core and the tests and config every package shares.
export const FULL_PATHS = [
  /^packages\/(engine|db)\//,
  /^apps\/worker\//,
  /approval|idempot|webhook|secret|\blease|migration/i,
  /^test\/(harness|integration|e2e|adversarial|drills)\//,
  /^(pack|deploy|ops|examples)\//,
  /^compose[^/]*\.yaml$/,
  /^\.github\/workflows\//,
  /^scripts\/(ci-|gate-)/,
  /^(vitest\.config\.ts|package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|\.node-version)$/,
  /^tsconfig[^/]*\.json$/,
];

const BROWSER_PATHS = [/^apps\/(console|site)\//, /^test\/browser\//];

/** Workspaces as {dir, name, project, deps}; project is the Vitest project prefix. */
export function readWorkspaces(root = '.') {
  return ['apps', 'packages'].flatMap((group) => {
    const groupDir = `${root}/${group}`;
    if (!existsSync(groupDir)) return [];
    return readdirSync(groupDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(`${groupDir}/${d.name}/package.json`))
      .map((d) => {
        const pkg = JSON.parse(readFileSync(`${groupDir}/${d.name}/package.json`, 'utf8'));
        const deps = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies };
        return {
          dir: `${group}/${d.name}`,
          name: pkg.name,
          project: d.name,
          deps: Object.keys(deps).filter((k) => String(deps[k]).startsWith('workspace:')),
        };
      });
  });
}

/** The changed workspaces plus every workspace that depends on one of them, by dir. */
export function affected(files, workspaces) {
  const hit = new Set(
    workspaces.filter((w) => files.some((f) => f.startsWith(`${w.dir}/`))).map((w) => w.name),
  );
  for (let grew = true; grew;) {
    grew = false;
    for (const w of workspaces) {
      if (!hit.has(w.name) && w.deps.some((d) => hit.has(d))) {
        hit.add(w.name);
        grew = true;
      }
    }
  }
  return workspaces
    .filter((w) => hit.has(w.name))
    .map((w) => w.dir)
    .sort();
}

export function scope(files, workspaces) {
  const fullBy = files.find((f) => FULL_PATHS.some((p) => p.test(f)));
  if (fullBy !== undefined) {
    return { full: true, projects: [], browser: true, reason: `${fullBy} changed` };
  }
  const dirs = affected(files, workspaces);
  const byDir = new Map(workspaces.map((w) => [w.dir, w.project]));
  // The root int, e2e and adversarial tests cross apps (SSRF guard, refund approval, chat
  // gateway), so no workspace list can say which of them a change reaches. They're small.
  const projects = [
    '*:unit',
    'root:int',
    'root:e2e',
    'root:adversarial',
    ...dirs.flatMap((d) => [`${byDir.get(d)}:int`, `${byDir.get(d)}:e2e`]),
  ];
  const browser =
    files.some((f) => BROWSER_PATHS.some((p) => p.test(f))) ||
    // The browser tests drive the console against a live api.
    dirs.some((d) => ['apps/api', 'apps/console', 'apps/site'].includes(d));
  return { full: false, projects, browser, reason: '' };
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = process.argv[2];
  if (base === undefined) {
    console.error('usage: node scripts/ci-scope.mjs <base-ref>');
    process.exit(2);
  }
  const files = execFileSync('git', ['diff', '--name-only', '--no-renames', `${base}...HEAD`], {
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean);
  const s = scope(files, readWorkspaces());
  process.stdout.write(
    [
      `full=${s.full}`,
      `projects=${s.projects.map((p) => `--project ${p}`).join(' ')}`,
      `browser=${s.browser}`,
      `reason=${s.reason}`,
      '',
    ].join('\n'),
  );
}
