import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  buildWiki,
  diffWiki,
  productVoiceProblems,
  rewriteLinks,
  sadMap,
  sections,
  slug,
  stripRequirements,
} from '../../../scripts/wiki-build.mjs';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const R = 'o/r';

describe('wiki build', () => {
  it('REQ-578: builds every page from main, with no repo-relative link or v2 tag left', () => {
    const pages = buildWiki(repo, R);
    expect([...pages.keys()].sort()).toEqual(
      [
        'API',
        'Architecture',
        'Design-decisions',
        'Glossary',
        'Home',
        'Limits',
        'Questions',
        'Run-state-machine-and-recovery',
        'Runbook',
        'Security',
        'Setup',
        'Throughput-and-capacity',
        'Use-cases',
        'Verification-and-limitations',
        '_Sidebar',
      ].sort(),
    );
    for (const [name, text] of pages) {
      expect(text, name).not.toMatch(/\]\((?!https?:|mailto:|#)[^)]*\.(md|png|svg)/);
      expect(text, name).not.toMatch(/(src|srcset)="(?!https?:)/);
      expect(text, name).not.toContain('<!-- v2:');
      expect(text, name).not.toContain('<!-- doc:');
    }
    expect(pages.get('Architecture')).toContain('## Design document map');
    expect(pages.get('Limits')).toContain('## Known limitations');
    expect(pages.get('Limits')).toMatch(/^On one shared 4 vCPU box/);
    expect(pages.get('Throughput-and-capacity')).toContain('## Estimates past what was measured');
  });

  it('REQ-578: the new landing sections get their own wiki pages and Home carries the price', () => {
    const pages = buildWiki(repo, R);
    expect(pages.get('Use-cases')).toContain('**Finance.**');
    expect(pages.get('Use-cases')).toContain('## Built for both sides');
    expect(pages.get('Security')).toContain('| **Audit log** |');
    expect(pages.get('Questions')).toContain('Can the AI go off script?');
    const home = pages.get('Home') ?? '';
    expect(home).toContain('## Price');
    expect(home).toContain('**Open source and free to self-host, plus a free hosted trial**');
    expect(home.indexOf('## Features')).toBeLessThan(home.indexOf('## Price'));
    for (const page of ['Use-cases', 'Security', 'Questions', 'Limits'])
      expect(home, page).toContain(`](${page}) |`);
    // README-only sections reach no page, and the old page name still lands somewhere.
    for (const [name, text] of pages) {
      expect(text, name).not.toContain('## For reviewers');
      expect(text, name).not.toContain('## Published proof');
      expect(text, name).not.toMatch(/^## Verification$/m);
      // A page's first section loses its heading, so the bodies are checked too.
      expect(text, name).not.toContain('Every graded section is below');
      expect(text, name).not.toContain('| What | Result | Date | Commit | Command | Record |');
      expect(text, name).not.toContain('Requirements and the test that proves each are in');
    }
    expect(pages.get('Verification-and-limitations')).toBe(
      'This page moved to [Limits](Limits).\n',
    );
    const sidebar = (pages.get('_Sidebar') ?? '').split('\n').filter((l) => l.startsWith('- '));
    expect(sidebar.slice(0, 3)).toEqual([
      '- [Use cases](Use-cases)',
      '- [Security](Security)',
      '- [Setup](Setup)',
    ]);
    expect(sidebar.join('\n')).not.toContain('Verification-and-limitations');
  });

  it('REQ-578: the built wiki carries no grading or requirement framing', () => {
    const pages = buildWiki(repo, R);
    expect(productVoiceProblems(pages)).toEqual([]);
    expect(pages.has('Demo')).toBe(false);
    expect(pages.has('Verification-report')).toBe(false);
    const fixture = new Map([
      [
        'P',
        [
          'Run it under `RELAY_PROFILE=graded` or `graded`.',
          'Run the graded gate.',
          'Then `pnpm gate:graded`, and see `pack/data`.',
          'A [link](https://x.test/e-024-req-588) is not prose.',
          'Proved by REQ-12.',
        ].join('\n'),
      ],
    ]);
    expect(productVoiceProblems(fixture)).toEqual([
      'P:2: Run the graded gate.',
      'P:3: Then `pnpm gate:graded`, and see `pack/data`.',
      'P:5: Proved by REQ-12.',
    ]);
    expect(
      stripRequirements(
        [
          'Keys are scoped (REQ-211, REQ-212). On by default (production only, REQ-276; D-12).',
          '| REQ-5: a step | ok |',
          'See [ADR](https://x.test/a.md), (D-1) and ([ADR](https://x.test/b.md), REQ-410).',
          '| Item | REQ | State |',
          '|---|---|---|',
          '| Export | REQ-769 part two | Planned |',
          '',
          '[specs](https://github.com/o/r/blob/main/specs/requirements.md#req-1) stay as words.',
        ].join('\n'),
      ).split('\n'),
    ).toEqual([
      'Keys are scoped. On by default (production only, D-12).',
      '| a step | ok |',
      'See [ADR](https://x.test/a.md), (D-1) and ([ADR](https://x.test/b.md)).',
      '| Item | State |',
      '|---|---|',
      '| Export | Planned |',
      '',
      'specs stay as words.',
    ]);
  });

  it('REQ-578: README-only fences and sections never reach the wiki', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-wiki-src-'));
    try {
      for (const doc of ['docs/RUNBOOK.md', 'docs/CAPACITY.md', 'docs/architecture/SAD.md']) {
        mkdirSync(join(dir, doc, '..'), { recursive: true });
        copyFileSync(join(repo, doc), join(dir, doc));
      }
      const readme = readFileSync(join(repo, 'README.md'), 'utf8').replace(
        '\n## Setup\n\n',
        [
          '\n## Setup\n\nBefore.<!-- readme-only:start --> INLINE-FENCE<!-- readme-only:end --> After.',
          '',
          '| A | B |',
          '|---|---|',
          '| kept | 1 |<!-- readme-only:start -->',
          '| ROW-FENCE | 2 |<!-- readme-only:end -->',
          '| also kept | 3 |',
          '',
          '<!-- readme-only:start -->',
          'BLOCK-FENCE',
          '<!-- readme-only:end -->',
          '',
          '',
        ].join('\n'),
      );
      writeFileSync(join(dir, 'README.md'), readme);
      const pages = buildWiki(dir, R);
      const setup = pages.get('Setup') ?? '';
      expect(setup).toContain(
        'Before. After.\n\n| A | B |\n|---|---|\n| kept | 1 |\n| also kept | 3 |\n',
      );
      for (const [name, text] of pages) {
        expect(text, name).not.toMatch(/FENCE|readme-only/);
        expect(text, name).not.toContain('Every graded section is below');
      }
      writeFileSync(join(dir, 'README.md'), `${readme}\n<!-- readme-only:start -->\nopen\n`);
      expect(() => buildWiki(dir, R)).toThrow(/readme-only fence is not closed/);
      const swapped = `${readme}\n<!-- readme-only:end -->\nleak\n<!-- readme-only:start -->\n`;
      writeFileSync(join(dir, 'README.md'), swapped);
      expect(() => buildWiki(dir, R)).toThrow(/readme-only fence is not closed/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('REQ-578: Home keeps the licence carve-out for pack/, and naming the folder is not coursework', () => {
    const license = (buildWiki(repo, R).get('Home') ?? '').split('## License\n')[1] ?? '';
    expect(license).toMatch(/Apache License 2\.0/);
    expect(license).toMatch(/`pack\/` .*third-party.*isn't covered by it/);
    expect(
      productVoiceProblems(new Map([['P', '`pack/` is third-party.\nSee `pack/docs/x.md`.']])),
    ).toEqual(['P:2: See `pack/docs/x.md`.']);
  });

  it('REQ-578: links to a heading that loses its REQ ids follow it to the stripped anchor', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-wiki-anchor-'));
    try {
      for (const doc of ['docs/CAPACITY.md', 'docs/architecture/SAD.md']) {
        mkdirSync(join(dir, doc, '..'), { recursive: true });
        copyFileSync(join(repo, doc), join(dir, doc));
      }
      const runbook = readFileSync(join(repo, 'docs/RUNBOOK.md'), 'utf8');
      expect(runbook).toContain('### First-run setup (REQ-431)\n');
      writeFileSync(
        join(dir, 'docs/RUNBOOK.md'),
        `${runbook}\nBack to [setup](#first-run-setup-req-431).\n`,
      );
      const readme = readFileSync(join(repo, 'README.md'), 'utf8').replace(
        '\n## Setup\n\n',
        '\n## Setup\n\nFirst run: [setup](docs/RUNBOOK.md#first-run-setup-req-431).\n\n',
      );
      writeFileSync(join(dir, 'README.md'), readme);
      const pages = buildWiki(dir, R);
      expect(pages.get('Runbook')).toContain('### First-run setup\n');
      expect(pages.get('Runbook')).toContain('Back to [setup](#first-run-setup).');
      expect(pages.get('Setup')).toContain('First run: [setup](Runbook#first-run-setup).');
      // Repo files keep GitHub's anchor, REQ ids and all.
      expect([...pages.values()].join('\n')).toContain(
        'docs/PLAYBOOK.md#kill--9-drill-req-008-req-009-req-026)',
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('REQ-578: links to wiki pages stay wiki links; repo files go to blob, folders to tree, images to raw', () => {
    const text = [
      '[s](#setup) [k](#known-limitations) [d](docs/DEMO.md#scene-1) [v](docs/verification-report.md)',
      '[sad](docs/architecture/SAD.md#6-engine-internals) [p](pack/) [web](https://x.test/a.md)',
      '![pic](docs/images/a.png) [![pic](docs/images/b.png)](docs/images/b.png)',
      '<img src="docs/assets/banner.svg"> <a href="#api-documentation">API</a> <a href="LICENSE">L</a>',
    ].join('\n');
    expect(rewriteLinks(text, 'README.md', R).split('\n')).toEqual([
      '[s](Setup) [k](Limits#known-limitations) [d](https://github.com/o/r/blob/main/docs/DEMO.md#scene-1) [v](https://github.com/o/r/blob/main/docs/verification-report.md)',
      '[sad](https://github.com/o/r/blob/main/docs/architecture/SAD.md#6-engine-internals) [p](https://github.com/o/r/tree/main/pack/) [web](https://x.test/a.md)',
      '![pic](https://raw.githubusercontent.com/o/r/main/docs/images/a.png) [![pic](https://raw.githubusercontent.com/o/r/main/docs/images/b.png)](https://github.com/o/r/blob/main/docs/images/b.png)',
      '<img src="https://raw.githubusercontent.com/o/r/main/docs/assets/banner.svg"> <a href="API">API</a> <a href="https://github.com/o/r/blob/main/LICENSE">L</a>',
    ]);
    // A doc's relative links resolve from the doc's own folder.
    expect(rewriteLinks('[r](../README.md#setup) [x](RUNBOOK.md#top)', 'docs/DEMO.md', R)).toBe(
      '[r](Setup) [x](Runbook#top)',
    );
  });

  it('REQ-578: the SAD map lists every SAD section and fails when a section is added or dropped', () => {
    const sad = Array.from(
      { length: 18 },
      (_, i) => `## ${String(i + 1)}. Part ${String(i + 1)}\n`,
    ).join('');
    expect(sadMap(sad, R)).toContain(
      '| [6. Part 6](https://github.com/o/r/blob/main/docs/architecture/SAD.md#6-part-6) |',
    );
    expect(() => sadMap(`${sad}## 19. New\n`, R)).toThrow(/add sections 19, drop none/);
    expect(() => sadMap(sad.replace('## 3. Part 3\n', ''), R)).toThrow(/add sections none, drop 3/);
  });

  it('REQ-578: every wiki anchor the console links exists in the built wiki', () => {
    const WIKI = 'https://github.com/geopjinfo/relay/wiki';
    const sources = ['apps/console/src/copy/copy.ts', 'apps/console/src/components/help-menu.tsx'];
    const links = sources.flatMap((file) => {
      const text = readFileSync(join(repo, file), 'utf8');
      expect(text, file).toContain(`const WIKI = '${WIKI}';`);
      return [...text.matchAll(/\$\{WIKI\}([^`]*)`|href=\{WIKI\}/g)].map((m) => m[1] ?? '');
    });
    // Help, the workflows and runs empty states, and both approvals tabs.
    expect(links).toHaveLength(5);
    const pages = buildWiki(repo, 'geopjinfo/relay');
    for (const link of links) {
      const [, page = 'Home', anchor] = /^(?:\/([^#]+))?(?:#(.+))?$/.exec(link) ?? [];
      const text = pages.get(page);
      expect(text, link).toBeDefined();
      if (anchor === undefined) continue;
      const anchors = [...(text ?? '').matchAll(/^#{1,6} (.+)$/gm)].map((m) => slug(m[1] ?? ''));
      expect(anchors, link).toContain(anchor);
    }
  });

  it('REQ-578: H2 sections ignore headings inside code fences', () => {
    const s = sections('intro\n## A\na\n```\n## not\n```\n## B\nb\n');
    expect([...s.keys()]).toEqual(['__intro__', 'A', 'B']);
    expect(s.get('A')).toBe('a\n```\n## not\n```\n');
  });

  it('REQ-578: --diff names the pages that changed, are new, or exist only in the wiki', () => {
    const dir = mkdtempSync(join(tmpdir(), 'relay-wiki-'));
    try {
      writeFileSync(join(dir, 'Home.md'), 'same\n');
      writeFileSync(join(dir, 'Setup.md'), 'old\n');
      writeFileSync(join(dir, 'Old-page.md'), 'x\n');
      const pages = new Map([
        ['Home', 'same\n'],
        ['Setup', 'new\n'],
        ['API', 'new page\n'],
      ]);
      expect(diffWiki(pages, dir)).toEqual({ changed: ['Setup', 'API'], extra: ['Old-page'] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
