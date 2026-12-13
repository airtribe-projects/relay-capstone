// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const html = read('../../index.html');
const css = read('../../src/site.css');
const page = (): Document => new DOMParser().parseFromString(html, 'text/html');

/** The body of the first block that opens with `head`, braces balanced. */
function block(source: string, head: string, from = 0): string {
  const start = source.indexOf(`${head} {`, from);
  if (start < 0) return '';
  let depth = 0;
  for (let i = source.indexOf('{', start); i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') depth -= 1;
    if (depth === 0) return source.slice(source.indexOf('{', start) + 1, i);
  }
  return '';
}

/** Scroll-driven motion: behind scroll timelines, then the system and the page's reduce switches. */
const scrollMotion = block(
  block(css, '@supports (animation-timeline: view())'),
  '@media (prefers-reduced-motion: no-preference)',
);
const gate = ":root:not([data-motion='reduce'])";
const keyframes = (name: string): string => block(css, `@keyframes ${name}`);

/** The `animation-range` a rule with exactly these selectors sets. */
function range(selectors: string[]): string {
  const head = selectors.map((s) => `${gate} ${s}`).join(',\n    ');
  return /animation-range: ([^;]+);/.exec(block(scrollMotion, head))?.[1] ?? '';
}

describe('section entrances (REQ-399, D-3142)', () => {
  it('REQ-399: every section label, heading and lead settle in on its view timeline, entry 0 to 60%', () => {
    const heads = ['main > section > .label', 'main > section > h2', 'main > section > h2 + p'].map(
      (s) => `${gate} ${s}`,
    );
    const rule = block(scrollMotion, heads.join(',\n    '));
    expect(rule).toMatch(/animation: settle linear both;/);
    expect(rule).toMatch(/animation-timeline: view\(\);/);
    expect(rule).toMatch(/animation-range: entry 0% entry 60%;/);
    // The selectors reach the sections' own heads, not the hero's or the pinned story's.
    const doc = page();
    const h2 = [...doc.querySelectorAll('main > section > h2')].map((el) => el.id);
    expect(h2).toEqual(
      expect.arrayContaining(['features-title', 'use-cases-title', 'faq-title', 'closing-title']),
    );
    expect(doc.querySelectorAll('main > section > .label').length).toBeGreaterThanOrEqual(5);
    expect(doc.querySelectorAll('main > section > h2 + p').length).toBeGreaterThanOrEqual(3);
    expect(doc.querySelector('.hero')?.matches('main > section > :is(.label, h2)')).toBe(false);
    expect(doc.querySelector('#story-title')?.matches('main > section > h2')).toBe(false);
  });

  it('REQ-399: the settle rise is 24 px with a fade, transform and opacity only', () => {
    const settle = keyframes('settle');
    expect(settle).toMatch(/opacity: 0;/);
    expect(settle).toMatch(/transform: translateY\(24px\);/);
    for (const prop of settle.matchAll(/([a-z-]+):/g)) {
      expect(['opacity', 'transform']).toContain(prop[1]);
    }
  });

  it('REQ-399: cards in a row arrive about 6% of the entry apart per column, and finish in view', () => {
    const three = ':is(.feature, .use-case, .security-cell)';
    const two = ':is(.free-card, .side)';
    expect(range([`${three}:nth-child(3n + 2)`, `${two}:nth-child(2n)`])).toBe(
      'entry 6% entry 66%',
    );
    expect(range([`${three}:nth-child(3n)`])).toBe('entry 12% entry 72%');
    // Each card row's grid holds only its cards, so nth-child counts columns.
    const doc = page();
    for (const grid of ['.feature-grid', '.use-case-grid', '.security-strip']) {
      const kids = [...(doc.querySelector(grid)?.children ?? [])];
      expect(kids.length, grid).toBeGreaterThan(2);
      expect(
        kids.every((k) => k.matches(three)),
        grid,
      ).toBe(true);
    }
    for (const grid of ['.free-grid', '.audience-grid']) {
      const kids = [...(doc.querySelector(grid)?.children ?? [])];
      expect(kids.length, grid).toBe(2);
      expect(
        kids.every((k) => k.matches(two)),
        grid,
      ).toBe(true);
    }
    // Every staggered range still ends inside the entry, so a card in view is never faded.
    for (const r of css.matchAll(/animation-range: entry (\d+)% entry (\d+)%/g)) {
      expect(Number(r[2])).toBeLessThanOrEqual(100);
    }
  });
});
