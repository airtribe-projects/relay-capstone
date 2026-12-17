import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { SHOTS } from '../../src/shots.js';

const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const html = read('../../index.html');
const css = read('../../src/site.css');
const section = /<section class="gallery"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';
const text = (fragment: string): string =>
  fragment
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

describe('the console gallery (REQ-398, D-3046)', () => {
  it('REQ-398: five console screens as cards, between the feature grid and the measured band', () => {
    expect(section).toMatch(
      /<section class="gallery" id="console" aria-labelledby="gallery-title">/,
    );
    const cards = [...section.matchAll(/<li class="shot-card" id="([^"]+)">([\s\S]*?)<\/li>/g)];
    expect(cards.map((m) => m[1])).toEqual(SHOTS.map((s) => s.card));
    expect(cards.map((m) => text(/<h3>([\s\S]*?)<\/h3>/.exec(m[2] ?? '')?.[1] ?? ''))).toEqual([
      'Every step and every retry',
      'The key each try carried',
      'Approve from your phone',
      'What the AI picked, checked',
      'One page per run, to share',
    ]);
    expect(html.indexOf('id="gallery-title"')).toBeGreaterThan(html.indexOf('id="features-title"'));
    expect(html.indexOf('id="gallery-title"')).toBeLessThan(html.indexOf('class="band"'));
    // Nothing to tab to inside the cards: the track can slide out of view.
    expect(section).not.toMatch(/<(a|button|input|select|textarea)\b|tabindex|\sstyle=/);
  });

  it('REQ-398: each screen has a caption naming it and a description with the product fact', () => {
    const cards = [...section.matchAll(/<li class="shot-card" id="([^"]+)">([\s\S]*?)<\/li>/g)].map(
      (m) => m[2] ?? '',
    );
    expect(
      cards.map((c) => text(/<figcaption>([\s\S]*?)<\/figcaption>/.exec(c)?.[1] ?? '')),
    ).toEqual([
      'The run timeline',
      'The step inspector',
      'The approval card',
      'The AI step',
      'The run page',
    ]);
    const alts = cards.map((c) => /\salt="([^"]+)"/.exec(c)?.[1] ?? '');
    for (const alt of alts) expect(alt.length, alt).toBeGreaterThan(40);
    const [timeline, inspector, approval, ai] = alts;
    expect(timeline).toContain('HTTP 503 on attempt 1 and HTTP 200 on attempt 2');
    expect(inspector).toContain('succeeded on attempt 2, with the idempotency key');
    expect(approval).toContain('with Reject and Approve buttons');
    expect(ai).toContain('not one of the allowed values refund_request, complaint and question');
  });

  it('REQ-399: the gallery pins and slides only with scroll timelines, full motion and a large window, and is a grid otherwise', () => {
    const block = /@supports \(animation-timeline: view\(\)\) \{[\s\S]*?\n\}/.exec(css)?.[0] ?? '';
    const pinned =
      /@media \(min-width: 64rem\) and \(min-height: 45rem\) \{([\s\S]*?)\n {4}\}/.exec(
        block,
      )?.[1] ?? '';
    expect(block.indexOf('@media (min-width: 64rem) and (min-height: 45rem)')).toBeGreaterThan(
      block.indexOf('prefers-reduced-motion: no-preference'),
    );
    expect(pinned).toMatch(/:root:not\(\[data-motion='reduce'\]\) \.gallery \{[^}]*height: 400vh;/);
    expect(pinned).toMatch(/\.gallery-pin \{[^}]*position: sticky;[^}]*top: 4\.5rem;/);
    expect(pinned).toMatch(
      /\.gallery-track \{[^}]*animation: slide linear both;[^}]*animation-timeline: --gallery;/,
    );
    const slide = /@keyframes slide \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
    expect([...slide.matchAll(/([a-z-]+):/g)].map((m) => m[1])).toEqual(['transform']);
    // Outside the block the track is a wrapping grid and nothing is sticky or tall.
    const outside = css.replace(block, '');
    expect(outside).toMatch(/\.gallery-track \{[^}]*display: grid;/);
    expect(outside).not.toMatch(/\.gallery[^{]*\{[^}]*(position: sticky|400vh)/);
  });
});
