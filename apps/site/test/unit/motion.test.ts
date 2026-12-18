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

describe('depth between sections (REQ-399, D-3143)', () => {
  const layered = ['.features', '.use-cases', '.closing'];

  it('REQ-399: features, use cases and the closing call have a dot-grid layer behind them that holds no text', () => {
    const layer = block(css, layered.map((s) => `${s}::before`).join(',\n'));
    expect(layer).toMatch(/content: '';/);
    expect(layer).toMatch(/z-index: -1;/);
    expect(layer).toMatch(/pointer-events: none;/);
    expect(layer).toMatch(
      /background-image: radial-gradient\(var\(--border\) 1px, transparent 1\.2px\);/,
    );
    // The layer reaches 2.5rem (40 px) past the section, so its 20 px drift never shows an edge.
    expect(layer).toMatch(/inset: -2\.5rem calc\(50% - 50vw\);/);
    const section = block(css, layered.join(',\n'));
    expect(section).toMatch(/isolation: isolate;/);
    expect(section).toMatch(/overflow-y: clip;/);
    expect(section).toMatch(/view-timeline-name: --section;/);
    // A pseudo-element, so the sections gain no markup, and so no text, for the layer.
    const doc = page();
    for (const s of layered) expect(doc.querySelector(`main > section${s}`), s).not.toBeNull();
  });

  it('REQ-399: the dot grid moves at most 40 px on its section view timeline, only with motion on', () => {
    const depth = keyframes('depth');
    const ys = [...depth.matchAll(/translateY\((-?\d+)px\)/g)].map((m) => Number(m[1]));
    expect(ys).toEqual([-20, 20]);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThanOrEqual(40);
    for (const prop of depth.matchAll(/([a-z-]+):/g)) expect(prop[1]).toBe('transform');
    const rule = block(scrollMotion, layered.map((s) => `${gate} ${s}::before`).join(',\n    '));
    expect(rule).toMatch(/animation: depth linear both;/);
    expect(rule).toMatch(/animation-timeline: --section;/);
    expect(rule).toMatch(/animation-range: cover 0% cover 100%;/);
  });

  it('REQ-399: the closing call reuses the hero glow and its drift', () => {
    const glow = block(css, '.hero-glow,\n.closing::after');
    expect(glow).toMatch(
      /radial-gradient\(\s*circle,\s*color-mix\(in srgb, var\(--accent\) 26%, transparent\),/,
    );
    // Its own rule puts it behind the copy as an empty layer.
    const own = [...css.matchAll(/\n\.closing::after \{([^}]*)\}/g)].map((m) => m[1] ?? '');
    expect(
      own.some((r) => /content: '';[\s\S]*z-index: -1;|z-index: -1;[\s\S]*content: '';/.test(r)),
    ).toBe(true);
    // Edge to edge and clipped like the hero, so the wide glow never scrolls the page sideways.
    expect(css).toMatch(
      /\n\.closing \{\s*margin-inline: calc\(50% - 50vw\);\s*padding-inline: max\(1\.75rem, calc\(50vw - 36\.25rem\)\);\s*overflow: clip;/,
    );
    const rule = block(scrollMotion, `${gate} .closing::after`);
    expect(rule).toMatch(/animation: drift-far linear both;/);
    expect(rule).toMatch(/animation-timeline: --section;/);
    expect(rule).toMatch(/animation-range: entry 0% cover 50%;/);
  });
});

describe('story clock (REQ-399, D-3144)', () => {
  const pinned = block(scrollMotion, '@media (min-width: 75rem) and (min-height: 47rem)');

  it('REQ-399: the run clock reads 58.4 s as text, beside an empty ticking copy hidden from screen readers', () => {
    const doc = page();
    const clock = doc.querySelector('.story-trace-head .story-clock');
    expect(clock?.querySelector('.story-clock-value')?.textContent).toBe('58.4 s');
    const tick = clock?.querySelector('.story-clock-tick');
    expect(tick?.getAttribute('aria-hidden')).toBe('true');
    expect(tick?.textContent).toBe('');
    // Without the story's motion or the script the copy is gone, so the clock reads 58.4 s.
    expect(block(css, '\n.story-clock-tick')).toMatch(/display: none;/);
  });

  it('REQ-399: the clock counts 0.0 s to 58.4 s on the story scroll timeline, with no script', () => {
    expect(block(css, '@property --t')).toMatch(
      /syntax: '<integer>';\s*inherits: false;\s*initial-value: 584;/,
    );
    const clock = keyframes('clock');
    expect(clock).toMatch(/from \{\s*--t: 0;\s*\}\s*to \{\s*--t: 584;\s*\}/);
    // It waits for the script's motion-ready too, so without the script the clock reads 58.4 s.
    const ready = ":root.motion-ready:not([data-motion='reduce'])";
    const tick = block(pinned, `${ready} .story-clock-tick`);
    expect(tick).toMatch(/display: block;/);
    expect(tick).toMatch(/animation: clock linear both;/);
    expect(tick).toMatch(/animation-timeline: --story;/);
    expect(tick).toMatch(/animation-range: contain 0% contain 90%;/);
    expect(tick).toMatch(
      /counter-reset: whole round\(down, var\(--t\) \/ 10, 1\) tenth mod\(var\(--t\), 10\);/,
    );
    expect(block(css, '.story-clock-tick::after')).toMatch(
      /content: counter\(whole\) '\.' counter\(tenth\) ' s';/,
    );
    // The real value keeps its box and turns transparent under the copy, so nothing shifts.
    expect(block(pinned, `${ready} .story-clock-value`)).toMatch(/color: transparent;/);
  });

  it('REQ-399: forced colours show only the real value', () => {
    expect(block(css, '@media (forced-colors: active)', css.indexOf('@keyframes clock'))).toMatch(
      /:root \.story-clock \.story-clock-tick \{\s*display: none;/,
    );
  });
});

describe('card hover depth and FAQ open (REQ-399, D-3145)', () => {
  const cards = ':is(.feature, .use-case)';
  const motionBlocks = [
    ...css.matchAll(/@media \(prefers-reduced-motion: no-preference\) \{([\s\S]*?)\n\}/g),
  ].map((m) => m[1] ?? '');
  const hoverMotion =
    motionBlocks.find((b) => b.includes(`${cards}:is(:hover, :focus-within)`)) ?? '';

  it('REQ-399: feature and use-case cards lift 4 px on hover and keyboard focus, over 200 ms', () => {
    expect(block(hoverMotion, `${gate} ${cards}`)).toMatch(/transition: translate 200ms ease;/);
    const lifted = block(hoverMotion, `${gate} ${cards}:is(:hover, :focus-within)`);
    expect(lifted).toMatch(/translate: 0 -4px;/);
    expect(lifted).toMatch(/z-index: 1;/);
    // Nothing lifts at the top level, so reduced motion and the page's Reduce keep the cards still.
    expect(css.replace(hoverMotion, '')).not.toMatch(/:hover[^{]*\{[^}]*translate: 0 -4px/);
  });

  it('REQ-399: the deeper shadow is a layer that fades in, so only translate and opacity move', () => {
    const layer = block(css, '.feature::after,\n.use-case::after');
    expect(layer).toMatch(/box-shadow:/);
    expect(layer).toMatch(/opacity: 0;/);
    expect(layer).toMatch(/content: '';/);
    expect(layer).toMatch(/pointer-events: none;/);
    expect(block(hoverMotion, `${gate} ${cards}::after`)).toMatch(
      /transition: opacity 200ms ease;/,
    );
    expect(block(hoverMotion, `${gate} ${cards}:is(:hover, :focus-within)::after`)).toMatch(
      /opacity: 1;/,
    );
    // The feature card no longer clips, so the layer's shadow shows past its edge.
    expect(block(css, '\n.feature')).not.toMatch(/overflow: hidden;/);
  });

  it('REQ-399: an FAQ answer opens with a 250 ms fade and height where the browser can, and snaps open elsewhere', () => {
    const supports = block(
      css,
      '@supports (interpolate-size: allow-keywords) and selector(::details-content)',
    );
    const motion = block(supports, '@media (prefers-reduced-motion: no-preference)');
    expect(block(motion, `${gate} .faq-item details`)).toMatch(/interpolate-size: allow-keywords;/);
    const closed = block(motion, `${gate} .faq-item details::details-content`);
    expect(closed).toMatch(/block-size: 0;/);
    expect(closed).toMatch(/opacity: 0;/);
    expect(closed).toMatch(/overflow-y: clip;/);
    expect(closed).toMatch(
      /transition:\s*block-size 250ms var\(--ease\),\s*opacity 250ms var\(--ease\),\s*content-visibility 250ms allow-discrete;/,
    );
    const open = block(motion, `${gate} .faq-item details[open]::details-content`);
    expect(open).toMatch(/block-size: auto;/);
    expect(open).toMatch(/opacity: 1;/);
    // Outside that block nothing touches the answer's box, so other browsers snap open.
    const head = '@supports (interpolate-size: allow-keywords) and selector(::details-content)';
    expect(css.replace(`${head} {${supports}}`, '')).not.toMatch(
      /details-content|interpolate-size/,
    );
  });
});

describe('the page reduce switch and forced colours reach every moving part (REQ-399)', () => {
  const motionBlocks = [
    ...css.matchAll(/@media \(prefers-reduced-motion: no-preference\) \{([\s\S]*?)\n\}/g),
  ].map((m) => m[1] ?? '');

  it('REQ-399: the cursor finishes its five blinks within 5 s', () => {
    const m = /\.cursor \{\s*animation: blink ([\d.]+)s steps\(1\) (\d+);/.exec(css);
    expect(Number(m?.[1]) * Number(m?.[2])).toBeLessThanOrEqual(5);
  });

  it('REQ-399: a gallery card never asks for more than the width it has', () => {
    expect(css).toMatch(/\.gallery-track \{[^}]*minmax\(min\(100%, 18rem\), 1fr\)/);
  });

  it('REQ-399: clip frames and the CTA press scale move only with both motion switches on', () => {
    for (const sel of ['.clip .frame', '.clip .f1', '.clip .f2', '.clip .f3', '.clip .f4']) {
      expect(scrollMotion).toContain(`${gate} ${sel} {`);
      expect(css).not.toContain(`\n    ${sel} {`);
    }
    expect(css).not.toMatch(/\n\.btn-link:active \{[^}]*transform/);
    expect(motionBlocks.join('\n')).toMatch(
      /:root:not\(\[data-motion='reduce'\]\) \.btn-link:active \{\s*transform: scale\(0\.97\);/,
    );
  });

  it('REQ-399: with motion off the integrations list wraps again, without the copy or the pause button', () => {
    expect(css).not.toMatch(/\n\.marquee\.playing \.marquee-(row|copy|pause)\b[^{]*\{/);
    const loop = motionBlocks.find((b) => b.includes('animation: marquee')) ?? '';
    expect(loop).toMatch(/\.marquee\.playing \.marquee-row \{[^}]*flex-wrap: nowrap;/);
    expect(loop).toContain(`${gate} .marquee.playing .marquee-copy {`);
    expect(loop).toContain(`${gate} .marquee.playing .marquee-pause {`);
  });

  it('REQ-399: the forced-colours rule outweighs the ticking copy shown with motion ready', () => {
    const forced = block(css, '@media (forced-colors: active)', css.indexOf('@keyframes clock'));
    expect(forced).toMatch(
      /:root\.motion-ready \.story-clock \.story-clock-tick,\s*:root \.story-clock \.story-clock-tick \{\s*display: none;/,
    );
    expect(css.indexOf(forced)).toBeGreaterThan(css.indexOf(':root.motion-ready:not'));
  });
});
