import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serveSite, type SiteServer } from './support/site-server.js';

// Landing motion in a real browser (REQ-399): scroll-driven reveals that follow the scroll
// position, a static page under reduced motion, and nothing that loops.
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

// The how clips sit on /demo.html since D-3055; the measured figures are the landing band's.
async function open(reducedMotion: 'reduce' | 'no-preference', path = '/'): Promise<Page> {
  if (browser === undefined || site === undefined) throw new Error('not started');
  const page = await browser.newPage({ reducedMotion, viewport: { width: 1280, height: 720 } });
  await page.goto(new URL(path, site.url).href);
  return page;
}

const opacity = (page: Page, selector: string): Promise<number> =>
  page.locator(selector).evaluate((el) => Number.parseFloat(getComputedStyle(el).opacity));

describe('landing motion (REQ-399)', () => {
  it('REQ-399: an answer below the fold settles in as it scrolls into view', async () => {
    const page = await open('no-preference');
    expect(await opacity(page, '#faq-self-host')).toBeLessThan(1);
    await page.locator('#faq-self-host').scrollIntoViewIfNeeded();
    await page.evaluate(() => {
      window.scrollBy(0, 400);
    });
    await expect.poll(() => opacity(page, '#faq-self-host')).toBe(1);
    await page.close();
  }, 60_000);

  it('REQ-399: under reduced motion everything is shown as it is', async () => {
    const page = await open('reduce');
    expect(await opacity(page, '#faq-self-host')).toBe(1);
    expect(await opacity(page, '#features .feature:last-child')).toBe(1);
    expect(await opacity(page, '#shot-run')).toBe(1);
    await page.close();
  }, 60_000);

  it('REQ-394: a how-it-works clip draws its frames in order as it scrolls into view', async () => {
    const page = await open('no-preference', '/demo.html');
    // Scrolls so the clip's view timeline sits at `progress` of its cover range.
    const scrollTo = (progress: number) =>
      page.locator('#how-test .clip').evaluate((el, p) => {
        const top = el.getBoundingClientRect().top + window.scrollY;
        const vh = window.innerHeight;
        window.scrollTo(0, top - vh + p * (vh + el.getBoundingClientRect().height));
      }, progress);
    expect(await opacity(page, '#how-test .f1')).toBeLessThan(1);
    // Past the first frame's range, before the last one's starts.
    await scrollTo(0.32);
    await expect.poll(() => opacity(page, '#how-test .f1')).toBe(1);
    expect(await opacity(page, '#how-test .f4')).toBeLessThan(1);
    await scrollTo(0.6);
    await expect.poll(() => opacity(page, '#how-test .f4')).toBe(1);
    await page.close();
  }, 60_000);

  it('REQ-394: under reduced motion every clip shows its final frame', async () => {
    const page = await open('reduce', '/demo.html');
    for (const step of ['#how-build', '#how-test', '#how-run']) {
      for (const f of ['.f1', '.f2', '.f3', '.f4']) {
        expect(await opacity(page, `${step} ${f}`)).toBe(1);
      }
    }
    await page.close();
  }, 60_000);

  // The hero copy's vertical offset from its laid-out place, in px (transform only, D-3041).
  const lift = (page: Page): Promise<number> =>
    page.locator('.hero-copy').evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).m42);

  it('REQ-399: the hero copy drifts against the scroll, by at most 12 px, and each stage layer by its own distance, as the hero leaves', async () => {
    const page = await open('no-preference');
    expect(await lift(page)).toBe(0);
    const height = await page.locator('.hero').evaluate((el) => el.getBoundingClientRect().height);
    await page.evaluate((h) => {
      window.scrollTo(0, h / 2);
    }, height);
    await expect.poll(() => lift(page)).toBeLessThan(-1);
    await page.evaluate(() => {
      window.scrollTo(0, 4000);
    });
    await expect.poll(() => lift(page)).toBe(-8);
    // Travel per layer: the copy and background stay inside 12 px; the stage layers carry text, so
    // each leaves at its own speed inside the same 12 px (D-3140, D-3141).
    const travel = (selectors: string[]) =>
      page.evaluate(
        (list) =>
          list.map((s) => {
            const el = document.querySelector(s);
            return el === null ? NaN : new DOMMatrix(getComputedStyle(el).transform).m42;
          }),
        selectors,
      );
    for (const px of await travel(['.hero-bg', '.hero-glow', '.hero-copy'])) {
      expect(Math.abs(px)).toBeLessThanOrEqual(12);
    }
    const stage = ['.run-card', '.chip-re', '.chip-ok', '.chip-bad'];
    await expect.poll(() => travel(stage)).toEqual([3, 6, 9, 12]);
    await page.close();
  }, 60_000);

  it('REQ-399: under reduced motion the hero copy stays where it is', async () => {
    const page = await open('reduce');
    await page.evaluate(() => {
      window.scrollTo(0, 300);
    });
    expect(await lift(page)).toBe(0);
    // The stage and glow stay put too, whatever the pointer does.
    await page.mouse.move(200, 200);
    await page.mouse.move(0, 0);
    const still = await page.evaluate(() =>
      ['.run-card', '.chip-ok', '.hero-glow'].flatMap((s) => {
        const el = document.querySelector(s);
        if (el === null) return [NaN];
        const style = getComputedStyle(el);
        const moved = style.translate === 'none' ? [0] : style.translate.split(' ').map(parseFloat);
        return [new DOMMatrix(style.transform).m42, ...moved];
      }),
    );
    for (const px of still) expect(px).toBe(0);
    await page.close();
  }, 60_000);

  it('REQ-399: with motion on, each hero layer follows the pointer by half its depth, the deepest by 12 px', async () => {
    const page = await open('no-preference');
    // The top left corner is half the depth (pointerShift gives 0.5, 0.5).
    await page.mouse.move(200, 200);
    await page.mouse.move(0, 0);
    const shift = (selector: string) =>
      page.locator(selector).evaluate((el) =>
        getComputedStyle(el)
          .translate.split(' ')
          .map((v) => Number.parseFloat(v)),
      );
    await expect.poll(() => shift('.chip-re')).toEqual([12, 12]);
    expect(await shift('.hero-glow')).toEqual([9, 9]);
    expect(await shift('.run-card')).toEqual([7, 7]);
    await page.close();
  }, 60_000);

  it('REQ-399: the crash story pins and walks its five steps as the section scrolls', async () => {
    // It pins only where all five steps fit under the header (D-3044).
    const page = await open('no-preference');
    await page.setViewportSize({ width: 1440, height: 900 });
    const rail = (n: number) =>
      page
        .locator(`.story-step-${String(n)}`)
        .evaluate((el) => Number.parseFloat(getComputedStyle(el, '::before').opacity));
    const scale = (selector: string) =>
      page.locator(selector).evaluate((el) => new DOMMatrix(getComputedStyle(el).transform).a);
    // Scrolls so the section's contain range sits at `progress`.
    const scrollTo = (progress: number) =>
      page.locator('#story').evaluate((el, p) => {
        const top = el.getBoundingClientRect().top + window.scrollY;
        window.scrollTo(0, top + p * (el.getBoundingClientRect().height - window.innerHeight));
      }, progress);
    expect(await page.locator('.story-pin').evaluate((el) => getComputedStyle(el).position)).toBe(
      'sticky',
    );
    await scrollTo(0.05);
    await expect.poll(() => rail(1)).toBe(1);
    expect(await rail(4)).toBe(0);
    expect(await scale('.story-bar-retry')).toBe(0);
    // The pin holds the story in view while the page moves under it.
    expect(
      await page.locator('.story-pin').evaluate((el) => Math.round(el.getBoundingClientRect().top)),
    ).toBe(72);
    await scrollTo(0.57);
    await expect.poll(() => rail(4)).toBe(1);
    expect(await rail(1)).toBe(0);
    await scrollTo(1);
    await expect.poll(() => scale('.story-bar-retry')).toBe(1);
    expect(await opacity(page, '.story-result')).toBe(1);
    await page.close();
  }, 60_000);

  it('REQ-399: under reduced motion the crash story is a plain list beside a finished trace', async () => {
    const page = await open('reduce');
    expect(await page.locator('.story-pin').evaluate((el) => getComputedStyle(el).position)).toBe(
      'static',
    );
    for (const bar of ['trigger', 'ai', 'wait', 'lost', 'retry', 'email']) {
      expect(
        await page.locator(`.story-bar-${bar}`).evaluate((el) => getComputedStyle(el).transform),
      ).toBe('none');
    }
    expect(await opacity(page, '.story-result')).toBe(1);
    expect(await opacity(page, '.story-tag-crash')).toBe(1);
    await page.close();
  }, 60_000);

  it('REQ-399: a measured number counts up once in view, over the real figure, without moving it', async () => {
    const page = await open('no-preference');
    const target = '.band-list [data-measured="throughput-ten-workers"] b';
    // Records, on the figure itself, each count copy added and each distinct box it had.
    await page.locator(target).evaluate((figure) => {
      const box = () => {
        const r = figure.getBoundingClientRect();
        return `${String(r.width)}x${String(r.height)}`;
      };
      figure.dataset.copies = '0';
      figure.dataset.boxes = box();
      new MutationObserver((records) => {
        for (const r of records) {
          for (const n of r.addedNodes) {
            if (n instanceof HTMLElement && n.classList.contains('count-shown')) {
              figure.dataset.copies = String(Number(figure.dataset.copies) + 1);
            }
          }
        }
        const seen = new Set((figure.dataset.boxes ?? '').split(' '));
        seen.add(box());
        figure.dataset.boxes = [...seen].join(' ');
      }).observe(figure, { subtree: true, childList: true, characterData: true });
    });
    await page.locator(target).scrollIntoViewIfNeeded();
    const data = (key: string) => page.locator(target).getAttribute(`data-${key}`);
    await expect.poll(() => data('copies')).toBe('1');
    await expect.poll(() => page.locator(`${target} .count-shown`).count()).toBe(0);
    // One box throughout: the count never moves the text around it.
    expect((await data('boxes'))?.split(' ')).toHaveLength(1);
    expect(await page.locator(target).innerText()).toBe('81');
    await page.close();
  }, 60_000);

  it('REQ-399: under reduced motion the measured numbers never count', async () => {
    const page = await open('reduce');
    await page
      .locator('.band-list [data-measured="throughput-ten-workers"]')
      .scrollIntoViewIfNeeded();
    await page.waitForTimeout(600);
    expect(await page.locator('.counting, .count-shown').count()).toBe(0);
    await page.close();
  }, 60_000);

  it('REQ-399: only the pausable integrations strip repeats, and the page loads only the demo script', async () => {
    const page = await open('no-preference');
    const timings = await page.evaluate(() =>
      document.getAnimations().map((a) => ({
        iterations: a.effect?.getComputedTiming().iterations ?? Number.POSITIVE_INFINITY,
        strip: a.effect instanceof KeyframeEffect && a.effect.target?.closest('.marquee') != null,
        cursor: a.effect instanceof KeyframeEffect && a.effect.target?.matches('.cursor') === true,
      })),
    );
    expect(timings.length).toBeGreaterThan(0);
    for (const t of timings.filter((x) => !x.strip && !x.cursor)) expect(t.iterations).toBe(1);
    // The wordmark's cursor blinks five times and stops (WCAG 2.2.2).
    for (const t of timings.filter((x) => x.cursor)) expect(t.iterations).toBe(5);
    // The strip's loop (D-3041) is the one exception, and its Pause button stops it.
    const loops = timings.filter((x) => x.strip && x.iterations === Number.POSITIVE_INFINITY);
    expect(loops.length).toBe(2);
    await page.getByRole('button', { name: 'Pause' }).first().click();
    const states = await page.evaluate(() =>
      document
        .getAnimations()
        .filter((a) => a.effect?.getComputedTiming().iterations === Number.POSITIVE_INFINITY)
        .map((a) => a.playState),
    );
    expect(states.every((s) => s === 'paused')).toBe(true);
    // The live demo's module (REQ-392) is the page's one script.
    expect(await page.locator('script').count()).toBe(1);
    expect(await page.locator('script[type="module"][src^="/assets/"]').count()).toBe(1);
    await page.close();
  }, 60_000);

  it.each(['/templates.html', '/demo.html'])(
    "REQ-399: %s's headline enters like the landing headline, settles, and its hero fits a phone",
    async (path) => {
      const page = await open('no-preference', path);
      // The same keyframes as the landing headline (D-3152), so the same 24 px and blur caps.
      const names = await page
        .locator('.page-hero h1 .w')
        .first()
        .evaluate((el) =>
          el.getAnimations().map((a) => (a instanceof CSSAnimation ? a.animationName : '')),
        );
      expect(names).toEqual(['rise', 'lift', 'unblur']);
      // The cards settle on the landing's scroll timeline, never on a clock.
      const card = path === '/templates.html' ? '.template-card' : '.how-step';
      const settle = await page
        .locator(card)
        .first()
        .evaluate((el) =>
          el
            .getAnimations()
            .map((a) => [
              a instanceof CSSAnimation ? a.animationName : '',
              a.timeline instanceof ViewTimeline,
            ]),
        );
      expect(settle).toContainEqual(['settle', true]);
      await expect.poll(() => opacity(page, '.page-hero h1 em .w:last-of-type')).toBe(1);
      // Nothing in the hero repeats.
      const loops = await page.evaluate(
        () =>
          document
            .querySelector('.page-hero')
            ?.getAnimations({ subtree: true })
            .filter((a) => a.effect?.getTiming().iterations === Infinity).length,
      );
      expect(loops).toBe(0);
      await page.setViewportSize({ width: 390, height: 844 });
      const box = await page.locator('.page-hero').evaluate((el) => {
        const r = el.getBoundingClientRect();
        return { bottom: r.bottom, wide: document.documentElement.scrollWidth };
      });
      expect(box.bottom).toBeLessThanOrEqual(844);
      expect(box.wide).toBe(390);
      await page.close();
    },
    60_000,
  );

  it.each(['/templates.html', '/demo.html'])(
    "REQ-399: under reduced motion %s's headline and cards stay where they are",
    async (path) => {
      const page = await open('reduce', path);
      const moving = await page.evaluate(
        () =>
          [...document.querySelectorAll('.page-hero h1 .w, .template-card, .how-step')].filter(
            (el) => el.getAnimations().length > 0,
          ).length,
      );
      expect(moving).toBe(0);
      expect(await opacity(page, '.page-hero h1 em .w:last-of-type')).toBe(1);
      await page.close();
    },
    60_000,
  );
});
