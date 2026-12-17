import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { claimProblems } from '../../../console/src/copy/copy.js';

const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const html = read('../../index.html');
const text = (fragment: string): string =>
  fragment
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
const section = /<section class="use-cases"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';
const cards = [
  ...section.matchAll(
    /<li class="use-case" id="([^"]+)">([\s\S]*?)<\/li>\s*(?=<li class="use-case"|<\/ul>\s*<\/section>)/g,
  ),
].map((m) => ({ id: m[1] ?? '', body: m[2] ?? '' }));
/** Every template the site offers, by its card's heading: on its own page since D-3055. */
const templates = [
  ...read('../../templates.html').matchAll(
    /<li class="template-card"[^>]*>[\s\S]*?<h3>([\s\S]*?)<\/h3>/g,
  ),
].map((m) => text(m[1] ?? ''));

describe('use cases by team (REQ-395, D-3047)', () => {
  it('REQ-395: three teams in order, between the console gallery and the measured band', () => {
    expect(section).toMatch(
      /<section class="use-cases" id="use-cases" aria-labelledby="use-cases-title">/,
    );
    expect(cards.map((c) => c.id)).toEqual(['use-finance', 'use-support', 'use-it']);
    expect(cards.map((c) => text(/<h3>([\s\S]*?)<\/h3>/.exec(c.body)?.[1] ?? ''))).toEqual([
      'Finance',
      'Support',
      'IT and platform',
    ]);
    expect(html.indexOf('id="use-cases-title"')).toBeGreaterThan(
      html.indexOf('id="gallery-title"'),
    );
    expect(html.indexOf('id="use-cases-title"')).toBeLessThan(html.indexOf('class="band"'));
  });

  it('REQ-395: each team names three real templates and links to the full list', () => {
    for (const c of cards) {
      const names = [...c.body.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => text(m[1] ?? ''));
      expect(names.length, c.id).toBe(3);
      for (const n of names) expect(templates, n).toContain(n);
      expect(c.body, c.id).toMatch(
        /<a class="btn-link small use-case-link" href="\/templates\.html">See all templates<\/a>/,
      );
    }
  });

  it('REQ-395: every sentence passes the claims check', () => {
    for (const sentence of text(section).split(/(?<=[.:])\s+/)) {
      expect(claimProblems(sentence), sentence).toEqual([]);
    }
  });
});
