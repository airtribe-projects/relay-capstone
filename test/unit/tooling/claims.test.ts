import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  lastReleaseDate,
  lintClaims,
  parseClaimsData,
  testFilesByReq,
  type ClaimsData,
  type LintInput,
} from '../../../apps/site/src/proof/claims.js';
import { renderProofMarkdown } from '../../../apps/site/src/proof/render.js';
import { readReport } from '../../../apps/site/src/proof/update.js';
import { siteConfig } from '../../../apps/site/vite.config.js';

const repoDir = fileURLToPath(new URL('../../../', import.meta.url));
const read = (path: string): string => readFileSync(join(repoDir, path), 'utf8');
const data = parseClaimsData(
  JSON.parse(read('apps/site/src/claims.json')),
  JSON.parse(read('apps/site/src/measured.json')),
);
// Claims sit on every page the site builds, not only the landing page (D-3055).
const siteInput = siteConfig.build?.rolldownOptions?.input;
const builtPages =
  typeof siteInput === 'object' && !Array.isArray(siteInput) ? Object.values(siteInput) : [];
const real: LintInput = {
  data,
  page: builtPages.map((p) => readFileSync(p, 'utf8')).join('\n'),
  readme: read('README.md'),
  traceability: read('docs/traceability.md'),
  changelog: read('CHANGELOG.md'),
  exists: (path) => existsSync(join(repoDir, path)),
};
const byReq = testFilesByReq(real.traceability);

const gitOk = (args: readonly string[]): boolean => {
  try {
    execFileSync('git', args, { cwd: repoDir, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};

// A small world for the lint's failure cases: one release, one done REQ, one claim.
const TRACE =
  '| REQ-900 | Thing | M | Area | src | docs | code | unit | t/thing.test.ts | none | done |';
const CHANGELOG = '## [Unreleased]\n\n## [v1.0] - 2026-12-01\n';
function world(over: Partial<ClaimsData> = {}, page?: string): LintInput {
  const base: ClaimsData = {
    claims: [{ id: 'fast', where: 'site', claim: 'It is fast.', security: false, proofs: ['t'] }],
    proofs: [
      {
        id: 't',
        kind: 'tests',
        what: 'Speed tests',
        reqs: ['REQ-900'],
        result: '3 of 3 tests passed in 1 files',
        date: '2026-12-02',
        commit: 'abcdef12',
      },
    ],
    measured: [],
    limits: [],
  };
  const claims = over.claims ?? base.claims;
  return {
    data: { ...base, ...over },
    page:
      page ??
      claims
        .filter((c) => c.where === 'site')
        .map((c) => `<li><p data-claim="${c.id}">${c.claim}</p></li>`)
        .join(''),
    readme: '',
    traceability: TRACE,
    changelog: CHANGELOG,
    exists: () => true,
  };
}
const TM = {
  id: 'tm',
  kind: 'document',
  what: 'Threat model',
  path: 'docs/architecture/threat-model.md',
} as const;
const withModel = (): ClaimsData['proofs'] => [...world().data.proofs, TM];
const claim = (proofs: string[], security = false): ClaimsData['claims'] => [
  { id: 'fast', where: 'site', claim: 'It is fast.', security, proofs },
];

describe('claims and their proof (REQ-594)', () => {
  it('REQ-594: every claim on the landing page and in the README has a proof entry with a recent full result', () => {
    expect(lintClaims(real)).toEqual([]);
    expect(data.claims.filter((c) => c.where === 'site').length).toBeGreaterThanOrEqual(20);
    expect(data.claims.filter((c) => c.where === 'readme').length).toBeGreaterThanOrEqual(2);
  });

  it('REQ-594: the claims lint holds itself: a fixture world with every rule met is clean', () => {
    expect(lintClaims(world())).toEqual([]);
  });

  it('REQ-594: fails a claim the page marks without an entry, or an entry the page does not mark or link', () => {
    expect(lintClaims(world({}, '<li data-claim="fast"></li><li data-claim="new"></li>'))).toEqual([
      'the landing page marks claim new, which has no proof entry',
    ]);
    // The site only marks its claims (D-3162); a README claim must link its docs/proof.md entry.
    const inReadme: ClaimsData['claims'] = [
      { id: 'fast', where: 'readme', claim: 'It is fast.', security: false, proofs: ['t'] },
    ];
    expect(
      lintClaims({
        ...world({ claims: inReadme }, ''),
        readme: '<!-- claim: fast --> It is fast.',
      }),
    ).toEqual(['claim fast does not link its proof entry']);
    expect(
      lintClaims({
        ...world({ claims: inReadme }, ''),
        readme: '<!-- claim: fast --> It is fast. [Proof](docs/proof.md#claim-fast)',
      }),
    ).toEqual([]);
    expect(lintClaims(world({}, '<p>nothing marked</p>'))).toContain(
      'claim fast is not marked on the site',
    );
  });

  it('REQ-594: fails a claim with no proof, or whose only proof has no recorded result', () => {
    expect(lintClaims(world({ claims: claim([]) }))).toContain('claim fast has no proof');
    expect(lintClaims(world({ claims: claim(['tm']), proofs: withModel() }))).toEqual(
      expect.arrayContaining([
        'claim fast has no proof with a recorded result',
        'proof t backs no claim',
      ]),
    );
    expect(lintClaims(world({ claims: claim(['nope']) }))).toContain(
      'claim fast cites nope, which is not a proof',
    );
  });

  it('REQ-594: fails a claim whose every result is older than the last release', () => {
    const stale = world();
    const old: LintInput = {
      ...stale,
      data: {
        ...stale.data,
        proofs: stale.data.proofs.map((p) =>
          p.kind === 'tests' ? { ...p, date: '2026-11-30' } : p,
        ),
      },
    };
    expect(lintClaims(old)).toContain('claim fast: t is older than the last release (2026-12-01)');
    expect(lastReleaseDate(read('CHANGELOG.md'))).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it('REQ-594: fails a tests proof whose last run did not fully pass, or whose REQ has no done row', () => {
    const w = world();
    const failing: LintInput = {
      ...w,
      data: {
        ...w.data,
        proofs: w.data.proofs.map((p) =>
          p.kind === 'tests'
            ? { ...p, result: 'FAILED: 2 of 3 tests passed in 1 files', reqs: ['REQ-901'] }
            : p,
        ),
      },
    };
    expect(lintClaims(failing)).toEqual(
      expect.arrayContaining([
        'proof t: last result is not a full pass (FAILED: 2 of 3 tests passed in 1 files)',
        'proof t: REQ-901 is not done in traceability',
      ]),
    );
  });

  it('REQ-594: a security claim must cite the threat model', () => {
    expect(lintClaims(world({ claims: claim(['t'], true) }))).toContain(
      "security claim fast doesn't cite the threat model",
    );
    expect(lintClaims(world({ claims: claim(['t', 'tm'], true), proofs: withModel() }))).toEqual(
      [],
    );
    const security = data.claims.filter((c) => c.security);
    expect(security.map((c) => c.id)).toEqual(
      expect.arrayContaining(['trust-audit', 'trust-roles', 'trust-secrets', 'trust-ssrf']),
    );
  });

  it('REQ-594: docs/proof.md is generated from the list, with the command, result, commit and date', () => {
    const page = renderProofMarkdown(data, byReq);
    expect(read('docs/proof.md'), 'run `pnpm proof:render`').toBe(page);
    for (const c of data.claims) expect(page, c.id).toContain(`<a id="claim-${c.id}"></a>`);
    for (const m of data.measured) expect(page, m.id).toContain(m.figure);
    expect(page).toContain('(architecture/threat-model.md)');
    expect(page).toMatch(/`pnpm vitest run [^`]+\.test\.ts`/);
    // The site carries no copy of it since D-3162.
    expect(existsSync(join(repoDir, 'apps/site/proof.html'))).toBe(false);
  });

  it('REQ-594: lead block shows the duplicate figure and its command before the first claim', () => {
    const duplicateGate = data.measured.find((m) => m.id === 'gate-duplicates');
    expect(duplicateGate).toBeDefined();
    if (duplicateGate === undefined) throw new Error('missing gate-duplicates fixture');
    const markdown = renderProofMarkdown(data, byReq);
    const lead = markdown.split('\n').find((l) => l.startsWith(`**${duplicateGate.figure}.**`));
    expect(lead).toBeDefined();
    expect(markdown.indexOf(lead ?? '')).toBeGreaterThan(markdown.indexOf('# The proof behind'));
    expect(markdown.indexOf(lead ?? '')).toBeLessThan(markdown.indexOf('<a id="claim-'));
    expect(lead).toContain(`\`${duplicateGate.command}\``);
    expect(lead).toContain('Verification report, section 11');
  });

  it('REQ-594: missing duplicate lead entry throws', () => {
    expect(() => renderProofMarkdown(world().data, testFilesByReq(TRACE))).toThrow(
      'no proof gate-duplicates',
    );
  });

  it('REQ-594: every recorded commit is in the history and no later than its date', () => {
    for (const p of data.proofs) {
      if (p.kind === 'document') continue;
      expect(
        gitOk(['cat-file', '-e', `${p.commit}^{commit}`]),
        `${p.id}: ${p.commit} missing; run \`git fetch --unshallow origin\` in a shallow clone`,
      ).toBe(true);
      expect(
        gitOk(['merge-base', '--is-ancestor', p.commit, 'HEAD']),
        `${p.id}: ${p.commit} is not in this branch's history`,
      ).toBe(true);
      const committed = execFileSync('git', ['log', '-1', '--format=%cs', p.commit], {
        cwd: repoDir,
        encoding: 'utf8',
      }).trim();
      expect(committed <= p.date, `${p.id}: ${p.commit} is from ${committed}`).toBe(true);
    }
  });

  it('REQ-594: the site builds the demo and templates pages beside the landing page, and no proof page', () => {
    const input = siteConfig.build?.rolldownOptions?.input;
    const pages = typeof input === 'object' && !Array.isArray(input) ? Object.values(input) : [];
    expect(pages.map((p) => p.split(/[\\/]/).at(-1))).toEqual([
      'index.html',
      'demo.html',
      'templates.html',
      'terms.html',
      'privacy.html',
      'acceptable-use.html',
    ]);
  });

  it('REQ-594: a fresh proof cannot carry a stale one beside it', () => {
    const w = world();
    const mixed: LintInput = {
      ...w,
      data: {
        ...w.data,
        claims: claim(['t', 'old']),
        proofs: [
          ...w.data.proofs,
          {
            id: 'old',
            kind: 'record',
            what: 'An older record',
            result: '87 s',
            date: '2026-11-01',
            commit: 'abcdef12',
            command: 'pnpm gate:graded',
            path: 'docs/verification-report.md',
          },
        ],
      },
    };
    expect(lintClaims(mixed)).toEqual([
      'claim fast: old is older than the last release (2026-12-01)',
    ]);
  });

  it('REQ-594: a result that covered a different number of files than the proof names now fails', () => {
    const w = world();
    const moved: LintInput = {
      ...w,
      traceability: TRACE.replace('t/thing.test.ts', 't/thing.test.ts, t/more.test.ts'),
    };
    expect(lintClaims(moved)).toContain('proof t: last run covered 1 files, it names 2');
  });

  it('REQ-594: browser tests stay out of a tests proof, since a plain run never loads them', () => {
    const byReqWithBrowser = testFilesByReq(
      TRACE.replace('t/thing.test.ts', 't/thing.test.ts, test/browser/x.browser.test.ts'),
    );
    expect(byReqWithBrowser.get('REQ-900')).toEqual(['t/thing.test.ts']);
  });

  it('REQ-594: the site may not link the retired proof page', () => {
    const page =
      '<li><p data-claim="fast">It is fast.</p><a href="/proof.html#claim-fast">Proof</a></li>';
    expect(lintClaims(world({}, page))).toEqual(['the site links the retired proof page']);
  });

  it('REQ-594: a run that dies before writing its report records every file as failed, not the old result', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-proof-test-'));
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect(readReport(join(dir, 'report.json')).size).toBe(0);
      expect(String(stderr.mock.calls[0]?.[0])).toMatch(/no test report/);
      const report = {
        testResults: [
          { name: 'a.test.ts', status: 'passed', assertionResults: [{ status: 'passed' }] },
        ],
      };
      writeFileSync(join(dir, 'report.json'), JSON.stringify(report));
      expect(readReport(join(dir, 'report.json')).get('a.test.ts')).toEqual({
        passed: 1,
        total: 1,
        failed: false,
      });
    } finally {
      stderr.mockRestore();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
