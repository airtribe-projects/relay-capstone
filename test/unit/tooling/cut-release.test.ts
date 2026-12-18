import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';

// REQ-803, D-3622: a release is tagged only after the whole suite and the graded gate pass on the
// exact commit, then its notes come from the CHANGELOG and its images from release.yml.

const repo = new URL('../../../', import.meta.url);
const text = (path: string): string => readFileSync(new URL(path, repo), 'utf8');
const record = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? { ...v } : {};
const wf = record(parse(text('.github/workflows/cut-release.yml')));
const jobs = record(wf['jobs']);
const job = (name: string) => record(jobs[name]);
const steps = (name: string) => {
  const list = job(name)['steps'];
  return (Array.isArray(list) ? Array.from<unknown>(list) : []).map(record);
};
const run = (s: Record<string, unknown> | undefined): string =>
  typeof s?.['run'] === 'string' ? s['run'] : '';
const verifyScript = run(steps('verify').find((s) => run(s).includes('GITHUB_REF')));

describe('cut-release workflow (REQ-803)', () => {
  it('REQ-803: only a manual run with a version starts it, and runs never cancel each other', () => {
    const on = record(wf['on']);
    expect(Object.keys(on)).toEqual(['workflow_dispatch']);
    expect(record(record(record(on['workflow_dispatch'])['inputs'])['version'])['required']).toBe(
      true,
    );
    expect(wf['concurrency']).toEqual({ group: 'cut-release', 'cancel-in-progress': false });
    expect(wf['permissions']).toEqual({ contents: 'read' });
  });

  it('REQ-803: the whole CI suite and the graded gate both pass before anything is tagged', () => {
    expect(job('suite')).toMatchObject({ needs: 'verify', uses: './.github/workflows/ci.yml' });
    expect(job('gate')['needs']).toBe('verify');
    const gate = steps('gate').map(run).join('\n');
    expect(gate).toContain('set -o pipefail');
    expect(gate).toContain('pnpm gate:graded 2>&1 | tee gate.log');
    expect(gate).toContain(
      'node scripts/release-notes.mjs --gate-log gate.log --commit "${GITHUB_SHA}" --version "${VERSION}" > notes.md',
    );
    expect(job('tag')['needs']).toEqual(['suite', 'gate']);
  });

  it('REQ-803: only the tag job can write, and it tags the tested commit and publishes the notes', () => {
    for (const name of ['verify', 'suite', 'gate'])
      expect(job(name)['permissions']).toBeUndefined();
    expect(job('tag')['permissions']).toEqual({ contents: 'write' });
    const tag = steps('tag').map(run).join('\n');
    expect(tag).toContain('git tag -a "${VERSION}" -m "Relay ${VERSION}" "${GITHUB_SHA}"');
    expect(tag).toContain('git push origin "refs/tags/${VERSION}"');
    expect(tag).toContain(
      'gh release create "${VERSION}" --verify-tag --title "${VERSION}" --notes-file notes.md',
    );
    // The version reaches scripts through env, never pasted into them.
    for (const name of Object.keys(jobs))
      for (const s of steps(name)) expect(run(s)).not.toContain('${{');
  });

  it('REQ-803: the images come from release.yml for that tag, with only the rights it signs with', () => {
    expect(job('images')).toEqual({
      needs: 'tag',
      permissions: {
        contents: 'read',
        packages: 'write',
        'id-token': 'write',
        attestations: 'write',
      },
      uses: './.github/workflows/release.yml',
      with: { tag: '${{ inputs.version }}' },
    });
  });

  describe('verify step', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-cut-release-'));
    afterAll(() => {
      rmSync(dir, { recursive: true, force: true });
    });
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
        cwd: dir,
        encoding: 'utf8',
      });
    git('init', '-q', '-b', 'main');
    writeFileSync(join(dir, 'CHANGELOG.md'), '## [Unreleased]\n\n## [v2.1.0] - 2026-12-18\n');
    git('add', '.');
    git('commit', '-q', '-m', 'x');
    git('tag', 'v2.0.4');
    const verify = (version: string, ref = 'refs/heads/main') =>
      spawnSync('bash', ['-e', '-c', verifyScript], {
        cwd: dir,
        encoding: 'utf8',
        env: { ...process.env, VERSION: version, GITHUB_REF: ref },
      });

    it('REQ-803: passes a new version on main whose CHANGELOG heading exists', () => {
      expect(verify('v2.1.0').status).toBe(0);
    });

    it.each([
      ['v2.1.0', 'refs/heads/feature/x', 'start cut-release on main'],
      ['2.1.0', 'refs/heads/main', 'is not vMAJOR.MINOR.PATCH'],
      ['v2.0.4', 'refs/heads/main', 'already tagged'],
      ['v2.2.0', 'refs/heads/main', 'has no ## [v2.2.0] heading'],
      ['v2.1', 'refs/heads/main', 'is not vMAJOR.MINOR.PATCH'],
    ])('REQ-803: refuses %s on %s', (version, ref, message) => {
      const r = verify(version, ref);
      expect(r.status).toBe(1);
      expect(r.stdout + r.stderr).toContain(message);
    });

    it('REQ-803: a dot in the version is not a wildcard', () => {
      writeFileSync(join(dir, 'CHANGELOG.md'), '## [v2x1x0] - 2026-12-18\n');
      expect(verify('v2.1.0').status).toBe(1);
    });
  });

  describe('tag step', () => {
    const tagScript = run(steps('tag').find((s) => run(s).includes('git tag -a')));
    const root = mkdtempSync(join(tmpdir(), 'relay-cut-tag-'));
    afterAll(() => {
      rmSync(root, { recursive: true, force: true });
    });
    const sh = (cwd: string, ...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
        cwd,
        encoding: 'utf8',
      }).trim();
    execFileSync('git', ['init', '-q', '--bare', join(root, 'remote.git')]);
    const work = join(root, 'work');
    execFileSync('git', ['clone', '-q', join(root, 'remote.git'), work], { stdio: 'ignore' });
    sh(work, 'commit', '-q', '--allow-empty', '-m', 'one');
    const first = sh(work, 'rev-parse', 'HEAD');
    sh(work, 'commit', '-q', '--allow-empty', '-m', 'two');
    const second = sh(work, 'rev-parse', 'HEAD');
    sh(work, 'push', '-q', 'origin', 'HEAD:refs/heads/main');
    // gh stub: logs each call; `release view` succeeds once a release was "created".
    const bin = join(root, 'bin');
    mkdirSync(bin);
    const log = join(root, 'gh.log');
    writeFileSync(
      join(bin, 'gh'),
      `#!/usr/bin/env bash\necho "gh $*" >> "${log}"\n[[ "$1 $2" == "release view" ]] && { grep -q "release create $3 " "${log}"; exit; }\nexit 0\n`,
    );
    chmodSync(join(bin, 'gh'), 0o755);
    const tag = (version: string, sha: string) =>
      spawnSync('bash', ['-e', '-c', tagScript], {
        cwd: work,
        encoding: 'utf8',
        env: {
          ...process.env,
          VERSION: version,
          GITHUB_SHA: sha,
          PATH: `${bin}:${process.env['PATH'] ?? ''}`,
        },
      });
    const remoteTag = (version: string) =>
      sh(work, 'ls-remote', 'origin', `refs/tags/${version}^{}`).split('\t')[0];
    const calls = () => readFileSync(log, 'utf8');

    it('REQ-803: tags the tested commit, publishes the release, and a re-run keeps both', () => {
      writeFileSync(log, '');
      expect(tag('v3.0.0', second).status).toBe(0);
      expect(remoteTag('v3.0.0')).toBe(second);
      expect(calls()).toContain(
        'gh release create v3.0.0 --verify-tag --title v3.0.0 --notes-file notes.md\n',
      );
      expect(tag('v3.0.0', second).status).toBe(0);
      expect(calls().match(/release create/g)).toHaveLength(1);
    });

    it('REQ-803: a pre-release version is published as a pre-release', () => {
      writeFileSync(log, '');
      expect(tag('v3.1.0-rc.1', second).status).toBe(0);
      expect(calls()).toContain('--notes-file notes.md --prerelease');
    });

    it('REQ-803: refuses when the tag already points at another commit', () => {
      const r = tag('v3.0.0', first);
      expect(r.status).toBe(1);
      expect(r.stdout + r.stderr).toContain(`v3.0.0 already points at ${second}`);
    });
  });
});
