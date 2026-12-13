import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serveSite, type SiteServer } from './support/site-server.js';

// The hero's entrance in a real browser (REQ-391, D-3041): the headline's words rise once and
// settle; under reduced motion they are simply there.
let site: SiteServer | undefined;
let browser: Browser | undefined;

beforeAll(async () => {
  site = await serveSite();
  browser = await chromium.launch();
}, 120_000);

afterAll(async () => {
  await browser?.close();
  await site?.close();
});

async function wordsState(reducedMotion: 'reduce' | 'no-preference', waitMs: number) {
  if (browser === undefined || site === undefined) throw new Error('not started');
  const page = await browser.newPage({ reducedMotion });
  await page.goto(site.url);
  await page.waitForTimeout(waitMs);
  const state = await page.locator('.hero h1').evaluate((h1) => {
    const words = [...h1.querySelectorAll('.w')];
    const animations = words.flatMap((w) => w.getAnimations());
    return {
      words: words.length,
      lastOpacity: Number.parseFloat(getComputedStyle(words.at(-1) ?? h1).opacity),
      running: animations.filter((a) => a.playState === 'running').length,
      iterations: [...new Set(animations.map((a) => a.effect?.getComputedTiming().iterations))],
      settled: words.every(
        (w) =>
          getComputedStyle(w).opacity === '1' &&
          new DOMMatrix(getComputedStyle(w).transform).isIdentity,
      ),
    };
  });
  await page.close();
  return state;
}

describe('hero entrance (REQ-391)', () => {
  it('REQ-391: the headline words rise once and end in place and still', async () => {
    const early = await wordsState('no-preference', 50);
    expect(early.words).toBeGreaterThan(4);
    expect(early.iterations).toEqual([1]);
    expect(early.lastOpacity).toBeLessThan(1);
    const settled = await wordsState('no-preference', 2000);
    expect(settled.running).toBe(0);
    expect(settled.settled).toBe(true);
  }, 60_000);

  it('REQ-391: under reduced motion the headline is simply there', async () => {
    const state = await wordsState('reduce', 50);
    expect(state.iterations).toEqual([]);
    expect(state.settled).toBe(true);
  }, 60_000);
});
