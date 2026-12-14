import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { claimProblems } from '../../../console/src/copy/copy.js';
import { parseClaimsData } from '../../src/proof/claims.js';

const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const html = read('../../index.html');
const css = read('../../src/site.css');
const demo = read('../../src/demo/demo.ts');
const { measured } = parseClaimsData(
  JSON.parse(read('../../src/claims.json')),
  JSON.parse(read('../../src/measured.json')),
);
// Where each band figure's "How it was measured" goes: the wiki page that explains it (D-3163).
const WIKI = 'https://github.com/geopjinfo/relay/wiki';
const HOW_MEASURED: Record<string, string> = {
  'gate-duplicates': `${WIKI}/Run-state-machine-and-recovery#exactly-once-recovery-approach`,
  'throughput-ten-workers': `${WIKI}/Throughput-and-capacity`,
  'throughput-slow-upstream': `${WIKI}/Throughput-and-capacity`,
};
const text = (fragment: string): string =>
  fragment
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const grid = /<section class="features"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';
const band = /<section class="band"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';
const cells = [...grid.matchAll(/<li class="feature">([\s\S]*?)<\/li>/g)].map((m) => m[1] ?? '');
const figures = [...band.matchAll(/<li([^>]*)>([\s\S]*?)<\/li>/g)].map((m) => ({
  attrs: m[1] ?? '',
  body: m[2] ?? '',
}));

describe('the feature grid and the measured band (REQ-393, D-3045)', () => {
  it('REQ-393: nine product features in order, right after the crash story', () => {
    expect(grid).toMatch(
      /<section class="features" id="features" aria-labelledby="features-title">/,
    );
    expect(cells.map((c) => text(/<h3>([\s\S]*?)<\/h3>/.exec(c)?.[1] ?? ''))).toEqual([
      'Build without code',
      'Test before it goes live',
      'Approvals where people are',
      'AI that stays in bounds',
      'Your keys, your spend',
      'Recovers on its own',
      'Connects to your stack',
      'Built for teams',
      'See every step',
    ]);
    expect(html.indexOf('id="features-title"')).toBeGreaterThan(html.indexOf('id="story-title"'));
    expect(html.indexOf('id="features-title"')).toBeLessThan(html.indexOf('id="gallery-title"'));
  });

  it('REQ-393: each feature has a glyph hidden from assistive tech and a sentence that passes the claims check', () => {
    for (const c of cells) {
      expect(c).toMatch(/^\s*<span class="glyph" aria-hidden="true">[^<]+<\/span>/);
      const body = text(/<p(?: data-claim="[^"]+")?>([\s\S]*?)<\/p>/.exec(c)?.[1] ?? '');
      expect(body.length, body).toBeGreaterThan(60);
      expect(claimProblems(body), body).toEqual([]);
    }
    // A "once" only ever comes with its condition.
    for (const m of text(grid).matchAll(/[^.]*\bonce\b[^.]*/gi)) {
      expect(m[0]).toMatch(/a service that honours the key acts on it at most once/);
    }
  });

  it('REQ-393: the band shows measured results, each figure from measured.json and linked to how it was measured', () => {
    expect(band).toMatch(/<section class="band" aria-label="Measured results">/);
    const results = figures.filter((f) => f.attrs.includes('data-measured'));
    expect(results.length).toBe(3);
    for (const f of results) {
      const id = /data-measured="([^"]+)"/.exec(f.attrs)?.[1] ?? '';
      const result = measured.find((r) => r.id === id);
      expect(result, id).toBeDefined();
      const shown = text(/<b>([\s\S]*?)<\/b>/.exec(f.body)?.[1] ?? '').replace(/,/g, '');
      expect(result?.figure.replace(/,/g, '') ?? '', id).toMatch(new RegExp(`\\b${shown}\\b`));
      // The link lands on the wiki page that explains the number, not on a proof page (D-3163).
      expect(f.body).toContain(`href="${HOW_MEASURED[id] ?? ''}"`);
    }
    const rest = figures.filter((f) => !f.attrs.includes('data-measured'));
    expect(rest.map((f) => text(f.body))).toEqual([
      '1 Command to start it once a token is set: docker compose up',
    ]);
    // Each caption says what its number is.
    expect(
      figures.map((f) => text(/<span>([^<]*)<\/span\s*>\s*<a/.exec(f.body)?.[1] ?? '')),
    ).toEqual([
      'Duplicates in 32 sends through a live kill -9 and two workers',
      'Runs a second at peak on 10 workers, Postgres alone',
      'Runs a second sustained, each with a 200 ms outside call',
      '',
    ]);
    // Every sentence in the grid and the band passes the claims check.
    for (const sentence of text(grid + band).split(/(?<=[.:])\s+/)) {
      expect(claimProblems(sentence), sentence).toEqual([]);
    }
  });

  it('REQ-399: cells settle in with the scroll, the hover rule moves only transform, and the band counts up', () => {
    const block = /@supports \(animation-timeline: view\(\)\) \{[\s\S]*?\n\}/.exec(css)?.[0] ?? '';
    expect(block).toMatch(
      /:root:not\(\[data-motion='reduce'\]\) \.feature,\s*:root:not\(\[data-motion='reduce'\]\) \.band-list li,[\s\S]*?\{\s*animation: settle linear both;/,
    );
    expect(css).toMatch(/\.band a:focus-visible \{[^}]*outline-color: currentColor;/);
    const hover = /\.feature::before \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(hover).toContain('transform: scaleX(0)');
    expect(css).toMatch(/\.feature:hover::before \{[^}]*transform: scaleX\(1\);/);
    // Transitions move only transform, translate and opacity (the hover lift and its shadow, D-3145).
    expect(css).not.toMatch(/\.feature[^{]*\{[^}]*transition: (?!transform|translate|opacity)/);
    expect(demo).toMatch(/querySelector\('\.band'\)[\s\S]*mountCounters\(band\)/);
  });
});
