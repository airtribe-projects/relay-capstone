// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { mountHero, pointerShift, type HeroHost } from '../../src/hero/hero.js';
import { parseClaimsData } from '../../src/proof/claims.js';
import { withSiteChrome } from '../../plugins/site-chrome.js';
import { withTryLink } from '../../plugins/try-link.js';

const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
// The page as built: the shared header and footer in place (D-3150).
const html = withSiteChrome(read('../../index.html'), '/index.html');
const css = read('../../src/site.css');
const { measured } = parseClaimsData(
  JSON.parse(read('../../src/claims.json')),
  JSON.parse(read('../../src/measured.json')),
);
const hero = /<section class="hero"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';

function text(fragment: string): string {
  return fragment
    .replace(/<[^>]+>/g, ' ')
    .replace(/&apos;/g, "'")
    .replace(/\s+/g, ' ')
    .replace(/ ([.,])/g, '$1')
    .trim();
}

function page(): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

function host(over: Partial<HeroHost> = {}): HeroHost {
  return {
    reduced: () => false,
    scrollY: () => 0,
    size: () => ({ width: 1000, height: 800 }),
    frame: (cb) => {
      cb();
      return 1;
    },
    watchMotion: () => () => undefined,
    ...over,
  };
}

describe('hero (REQ-391)', () => {
  it('REQ-391: leads with the product promise, accented, and one paragraph on what Relay does', () => {
    const h1 = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(hero)?.[1] ?? '';
    expect(text(h1)).toBe("Automate the work that can't go wrong twice.");
    expect(text(/<em[^>]*>([\s\S]*?)<\/em/.exec(h1)?.[1] ?? '')).toBe("can't go wrong twice.");
    expect(text(/<p class="hero-label">([\s\S]*?)<\/p>/.exec(hero)?.[1] ?? '')).toBe(
      'Open source · self-hosted · Apache-2.0',
    );
    const lead = text(/<p class="lead">([\s\S]*?)<\/p>/.exec(hero)?.[1] ?? '');
    expect(lead).toMatch(/^Relay runs AI workflows for /);
    // The lead names the three things behind "twice": resume, approvals and bounded AI.
    expect(lead).toMatch(/picks up where it stopped/);
    expect(lead).toMatch(/approve/);
    expect(lead).toMatch(/only chooses from the options you allow/);
  });

  it('REQ-391: offers See it run and Read the docs, with See it live between them on a hosted console', () => {
    const links = [
      ...hero.matchAll(
        /<a\s+class="btn-link[^"]*"\s+href="([^"]+)"(?:\s+data-cta="[^"]*")?\s*>([^<]+)<\/a\s*>/g,
      ),
    ];
    expect(links.map((m) => (m[2] ?? '').trim())).toEqual(['See it run', 'Read the docs']);
    // See it run goes to the live demo (REQ-392), on its own page since D-3055.
    expect(links[0]?.[1]).toBe('/demo.html');
    expect(read('../../demo.html')).toContain('id="demo-title"');
    // The docs are the wiki, never the README (D-3151).
    expect(links[1]?.[1]).toBe('https://github.com/geopjinfo/relay/wiki');
    // With a console named, See it live lands between the two (REQ-486).
    const built = withTryLink(html, 'https://demo.relay.example/console/');
    const cta = /<p class="cta">([\s\S]*?)<\/p>/.exec(built)?.[1] ?? '';
    expect([...cta.matchAll(/>([^<>]+)<\/a\s*>/g)].map((m) => (m[1] ?? '').trim())).toEqual([
      'See it run',
      'See it live',
      'Read the docs',
    ]);
  });

  it('REQ-391: each hero figure is a measured result or the template count, never sample data', () => {
    const doc = page();
    const items = [...doc.querySelectorAll('.hero-figures li')];
    expect(items).toHaveLength(3);
    for (const li of items.filter((el) => el.hasAttribute('data-measured'))) {
      const result = measured.find((r) => r.id === li.getAttribute('data-measured'));
      expect(result?.status, li.textContent).toBe('measured');
      // The headline number appears in the recorded figure.
      const big = (li.querySelector('b')?.textContent ?? '').trim();
      const figure = result?.figure ?? '';
      // The number shown is a whole number in the recorded figure, not part of a longer one.
      const exact = new RegExp(`(?<![\\d,.])${big.replace(/,/g, ',?')}(?![\\d,.])`);
      expect(figure, big).toMatch(exact);
    }
    const tpl = doc.querySelector('.hero-figures li[data-templates] b')?.textContent.trim();
    const templates = read('../../templates.html');
    const cards = (
      /<section class="templates"[\s\S]*?<\/section>/.exec(templates)?.[0] ?? ''
    ).match(/class="template-card"/g);
    expect(Number(tpl)).toBe(cards?.length ?? 0);
  });

  it('REQ-391: the run card and chips are decoration, built from classes with no inline style', () => {
    const doc = page();
    const stage = doc.querySelector('.hero-stage');
    expect(stage?.getAttribute('aria-hidden')).toBe('true');
    expect([...doc.querySelectorAll('.run-rows li')].map((li) => li.className)).toEqual([
      'r-trigger',
      'r-ai',
      'r-cond',
      'r-wait',
      'r-send',
      'r-mail',
    ]);
    expect(doc.querySelectorAll('.hero-stage .chip')).toHaveLength(3);
    // The card says it is an example, so its timings are never read as a measurement.
    expect(stage?.querySelector('.run-card-head')?.textContent.trim()).toMatch(/^Example run/);
    expect(hero).not.toMatch(/\sstyle=/);
  });

  it('REQ-391: the entrance and parallax animate transform and opacity only, and stop under reduced motion', () => {
    const frames = [...css.matchAll(/@keyframes ([\w-]+) \{([\s\S]*?)\n\}/g)];
    for (const name of ['rise', 'appear', 'draw', 'drift', 'drift-far', 'drift-near', 'fill']) {
      const body = frames.find((m) => m[1] === name)?.[2] ?? '';
      expect(body, name).not.toBe('');
      for (const prop of body.matchAll(/([a-z-]+):/g)) {
        expect(['opacity', 'transform']).toContain(prop[1]);
      }
    }
    // Every rise and drift stays inside ADR-0013's 12 px.
    for (const name of ['rise', 'drift', 'drift-far', 'drift-near']) {
      const body = frames.find((m) => m[1] === name)?.[2] ?? '';
      const px = Number(/translateY\((-?\d+)px\)/.exec(body)?.[1]);
      expect(Math.abs(px), name).toBeLessThanOrEqual(12);
    }
    for (const name of ['drift', 'drift-far', 'drift-near']) {
      const body = frames.find((m) => m[1] === name)?.[2] ?? '';
      const px = Number(/translateY\((-?\d+)px\)/.exec(body)?.[1]);
      expect(Math.abs(px)).toBeLessThanOrEqual(12);
    }
    // The hero's animations only run inside the no-preference query, never at the top level.
    const motion = [
      ...css.matchAll(/@media \(prefers-reduced-motion: no-preference\) \{([\s\S]*?)\n\}/g),
    ]
      .map((m) => m[1] ?? '')
      .join('\n');
    expect(motion).toMatch(/\.hero h1 \.w \{\s*animation: rise/);
    // The cursor blinks five times, and only with motion on.
    expect(css).not.toMatch(/\n\.cursor \{[^}]*animation/);
    expect(css).toMatch(
      /:root:not\(\[data-motion='reduce'\]\) \.cursor \{\s*animation: blink 1s steps\(1\) 5;/,
    );
    // Every hero and marquee animation sits behind the page's own reduce switch as well.
    for (const sel of ['.hero h1 .w', '.hero-stage .layer', '.run-rows i::before']) {
      expect(css).toContain(`:root:not([data-motion='reduce']) ${sel} {`);
    }
    expect(css).toMatch(
      /:root:not\(\[data-motion='reduce'\]\) \.marquee\.playing \.marquee-row \{\s*animation: marquee/,
    );
  });

  it('REQ-391: a 2 px bar shows how far the page has scrolled, under reduced motion too', () => {
    expect(html).toMatch(/<div class="progress" aria-hidden="true"><\/div>/);
    const supports =
      /@supports \(animation-timeline: scroll\(\)\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
    // The bar's rule comes before the motion query, so reduced motion keeps it.
    const bar = supports.indexOf('.progress {');
    expect(bar).toBeGreaterThan(-1);
    expect(bar).toBeLessThan(supports.indexOf('prefers-reduced-motion'));
    expect(css).toMatch(/\.progress \{[^}]*height: 2px;/);
  });

  it('REQ-391: the marquee pauses on hover, keyboard focus and the button', () => {
    // Same block and prefix as the running rule, so the pause outranks the shorthand.
    const gate = ":root:not([data-motion='reduce'])";
    const block =
      [...css.matchAll(/@media \(prefers-reduced-motion: no-preference\) \{([\s\S]*?)\n\}/g)]
        .map((m) => m[1] ?? '')
        .find((b) => b.includes('animation: marquee')) ?? '';
    for (const state of [
      '.marquee.playing:hover',
      '.marquee.playing:focus-within',
      '.marquee.paused',
    ]) {
      expect(block).toContain(`${gate} ${state} .marquee-row`);
    }
    expect(block).toMatch(/animation-play-state: paused;/);
    expect(css).toMatch(/\.marquee-pause\[aria-pressed='true'\] \{/);
  });
});

// The deep hero (REQ-399, D-3141): every layer moves at its own depth with the pointer and its own
// speed with the scroll; the stage layers carry text, so all stay within ADR-0013's 12 px (D-3140).
describe('deep hero (REQ-399)', () => {
  const frames = [...css.matchAll(/@keyframes ([\w-]+) \{([\s\S]*?)\n\}/g)];
  const keyframes = (name: string): string => frames.find((m) => m[1] === name)?.[2] ?? '';
  const lifted = (name: string): number =>
    Number(/translateY\((-?\d+)px\)/.exec(keyframes(name))?.[1]);
  const depth = (sel: string): number =>
    Number(new RegExp(`\\n\\${sel} \\{\\s*--depth: (\\d+);`).exec(css)?.[1]);
  const supportsScroll =
    /@supports \(animation-timeline: scroll\(\)\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';

  it('REQ-399: the run card and chips sit at pointer depths 14 to 24, so their text moves 12 px at most, and the glow follows at depth 18', () => {
    const depths = ['.run-card', '.chip-ok', '.chip-bad', '.chip-re'].map(depth);
    expect(depths).toEqual([14, 20, 16, 24]);
    // A layer moves by half its depth at most, and these layers carry reading text.
    for (const d of depths) expect(d / 2).toBeLessThanOrEqual(12);
    expect(css).toMatch(
      /\n\.hero-glow(?:,\n[^{]+)? \{[^}]*translate: calc\(var\(--px, 0\) \* 18px\) calc\(var\(--py, 0\) \* 18px\);/,
    );
    // The page's own Reduce setting stills the glow at once, like the layers.
    expect(css).toMatch(/:root\[data-motion='reduce'\] \.hero-glow \{\s*translate: none;/);
  });

  it('REQ-399: each stage layer scatters at its own speed as the hero leaves, its text within 12 px: card 3 px, chips 6 to 12 px', () => {
    expect(lifted('scatter-card')).toBe(3);
    const chips = ['scatter-near', 'scatter-mid', 'scatter-far'].map(lifted);
    expect(chips).toEqual([6, 9, 12]);
    for (const name of ['scatter-card', 'scatter-near', 'scatter-mid', 'scatter-far']) {
      for (const prop of keyframes(name).matchAll(/([a-z-]+):/g)) expect(prop[1]).toBe('transform');
    }
    // On the hero's own view timeline, behind scroll timelines, both reduce switches and the
    // script's motion-ready, so a saved Reduce never scatters a frame.
    const motion =
      /@media \(prefers-reduced-motion: no-preference\) \{([\s\S]*?)\n {2}\}/.exec(
        supportsScroll,
      )?.[1] ?? '';
    const gate = ":root.motion-ready:not([data-motion='reduce']) .hero-stage";
    expect(motion).toMatch(
      new RegExp(
        `${gate.replace(/[.()[\]']/g, '\\$&')} \\.layer \\{\\s*animation:\\s*appear 600ms var\\(--ease\\) both,\\s*scatter-card linear both;[^}]*animation-timeline: auto, --hero;[^}]*animation-range:\\s*normal,\\s*exit 0% exit 100%;`,
      ),
    );
    for (const [chip, name] of [
      ['.chip-re', 'scatter-near'],
      ['.chip-ok', 'scatter-mid'],
      ['.chip-bad', 'scatter-far'],
    ] as const) {
      expect(motion).toContain(`${gate} ${chip} {\n      animation-name: appear, ${name};`);
    }
  });

  it('REQ-399: the headline words rise 24 px out of a 6 px blur, 60 ms apart, and the blur is the only filter that animates', () => {
    // rise keeps REQ-391's 12 px; lift adds 12 px on translate, which composes with it.
    expect(lifted('rise')).toBe(12);
    expect(keyframes('lift')).toMatch(/^\s*from \{\s*translate: 0 12px;\s*\}\s*$/);
    // The blur has its own keyframes, so rise keeps to transform and opacity (REQ-391).
    expect([...keyframes('unblur').matchAll(/([a-z-]+):/g)].map((m) => m[1])).toEqual(['filter']);
    expect(keyframes('unblur')).toMatch(/filter: blur\(6px\);/);
    for (const [name, body] of frames.map((m) => [m[1], m[2]] as const)) {
      if (name !== 'unblur') expect(body, name).not.toMatch(/filter:/);
    }
    expect(css).toMatch(
      /\.hero h1 \.w \{\s*animation: rise [^;]+ both;[^}]*animation-name: rise, lift, unblur;\s*animation-delay: calc\(100ms \+ var\(--i, 0\) \* 60ms\);/,
    );
  });
});

describe('hero script (REQ-391)', () => {
  it('REQ-391: the header gains its hairline once the page scrolls', () => {
    // The live document, since a parsed one has no window to scroll.
    document.documentElement.innerHTML = page().documentElement.innerHTML;
    const doc = document;
    let y = 0;
    mountHero(doc, host({ scrollY: () => y }));
    const bar = doc.querySelector('.bar');
    expect(bar?.classList.contains('stuck')).toBe(false);
    y = 40;
    doc.defaultView?.dispatchEvent(new Event('scroll'));
    expect(bar?.classList.contains('stuck')).toBe(true);
  });

  it('REQ-399: pointer parallax moves a layer by at most half its depth, so the deepest stays within 12 px', () => {
    const size = { width: 1000, height: 800 };
    for (const [x, y] of [
      [0, 0],
      [1000, 800],
      [-500, 5000],
      [500, 400],
    ] as const) {
      const { px, py } = pointerShift(x, y, size);
      // The deepest layer has depth 24 and carries text, so ADR-0013's 12 px reading cap holds.
      expect(Math.abs(px * 24)).toBeLessThanOrEqual(12);
      expect(Math.abs(py * 24)).toBeLessThanOrEqual(12);
    }
    // A corner reaches half the depth, the centre none.
    expect(pointerShift(0, 0, size)).toEqual({ px: 0.5, py: 0.5 });
    expect(pointerShift(500, 400, size)).toEqual({ px: 0, py: 0 });
  });

  it('REQ-399: the pointer offsets land on the whole hero, so the glow follows them too', () => {
    // The live document, since a parsed one has no window to listen on.
    document.documentElement.innerHTML = page().documentElement.innerHTML;
    const doc = document;
    const stop = mountHero(doc, host());
    doc.defaultView?.dispatchEvent(new MouseEvent('pointermove', { clientX: 0, clientY: 0 }));
    const hero = doc.querySelector<HTMLElement>('.hero');
    expect(hero?.style.getPropertyValue('--px')).toBe('0.5');
    expect(hero?.style.getPropertyValue('--py')).toBe('0.5');
    stop();
  });

  it('REQ-391: the marquee loops with a pause button, and stays a still list under reduced motion', () => {
    const doc = page();
    mountHero(doc, host());
    const marquee = doc.querySelector('.marquee');
    const pause = doc.querySelector<HTMLButtonElement>('.marquee-pause');
    expect(marquee?.classList.contains('playing')).toBe(true);
    pause?.click();
    expect(marquee?.classList.contains('paused')).toBe(true);
    expect(pause?.getAttribute('aria-pressed')).toBe('true');
    expect(pause?.textContent).toBe('Pause');

    const still = page();
    const frame = vi.fn(() => 1);
    mountHero(still, host({ reduced: () => true, frame }));
    expect(still.querySelector('.marquee')?.classList.contains('playing')).toBe(false);
    still.defaultView?.dispatchEvent(new Event('pointermove'));
    expect(frame).not.toHaveBeenCalled();
  });

  it('REQ-391: the hero follows Reduce motion as it changes, and a queued parallax frame is dropped', () => {
    // The live document, since a parsed one has no window to listen on.
    document.documentElement.innerHTML = page().documentElement.innerHTML;
    const doc = document;
    let reduced = true;
    let changed = (): void => undefined;
    let queued: (() => void)[] = [];
    const stop = mountHero(
      doc,
      host({
        reduced: () => reduced,
        frame: (cb) => queued.push(cb),
        watchMotion: (cb) => {
          changed = cb;
          return () => undefined;
        },
      }),
    );
    const marquee = doc.querySelector('.marquee');
    const heroEl = doc.querySelector<HTMLElement>('.hero');
    const flush = (): void => {
      const run = queued;
      queued = [];
      for (const cb of run) cb();
    };
    expect(marquee?.classList.contains('playing')).toBe(false);
    // Clearing a saved Reduce brings the loop and the parallax back.
    reduced = false;
    changed();
    expect(marquee?.classList.contains('playing')).toBe(true);
    doc.defaultView?.dispatchEvent(new MouseEvent('pointermove', { clientX: 0, clientY: 0 }));
    flush();
    expect(heroEl?.style.getPropertyValue('--px')).toBe('0.5');
    // Turning it on again stills both, and a frame already queued leaves the offsets cleared.
    doc.defaultView?.dispatchEvent(new MouseEvent('pointermove', { clientX: 1000, clientY: 800 }));
    reduced = true;
    changed();
    flush();
    expect(marquee?.classList.contains('playing')).toBe(false);
    expect(heroEl?.style.getPropertyValue('--px')).toBe('');
    doc.defaultView?.dispatchEvent(new MouseEvent('pointermove', { clientX: 0, clientY: 0 }));
    expect(queued).toHaveLength(0);
    stop();
  });

  it('REQ-391: the marquee copy is hidden from assistive tech, so each name is read once', () => {
    const doc = page();
    const rows = [...doc.querySelectorAll('.marquee-row')];
    expect(rows).toHaveLength(2);
    expect(rows[1]?.getAttribute('aria-hidden')).toBe('true');
    expect(rows[0]?.textContent).toBe(rows[1]?.textContent);
  });
});
