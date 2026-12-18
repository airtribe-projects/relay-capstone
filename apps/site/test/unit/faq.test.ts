// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { MOTION_KEY, mountMotion, type MotionStore } from '../../src/demo/demo.js';
import { ABUSE_ADDRESS } from '../../src/legal.js';
import { withSiteChrome } from '../../plugins/site-chrome.js';

// jsdom can't read files by import.meta.url, so find the page from the repo root.
const site = (path: string): string => readFileSync(join(process.cwd(), 'apps/site', path), 'utf8');
// The page as built: the shared header and footer in place (D-3150).
const html = withSiteChrome(site('index.html'), '/index.html');
const css = site('src/site.css');
const repo = 'https://github.com/geopjinfo/relay';

function text(fragment: string): string {
  return fragment
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const sectionOf = (name: string): string =>
  new RegExp(`<section class="${name}"[\\s\\S]*?</section>`).exec(html)?.[0] ?? '';

function faq(id: string): { open: boolean; question: string; answer: string; claim: string } {
  const m = new RegExp(
    `<div class="faq-item" id="${id}">\\s*<details( open)?>([\\s\\S]*?)</details>\\s*</div>`,
  ).exec(html);
  const body = m?.[2] ?? '';
  const answer = /<p( data-claim="[^"]+")?>([\s\S]*?)<\/p>/.exec(body);
  return {
    open: m?.[1] !== undefined,
    question: text(/^\s*<summary><h3>([\s\S]*?)<\/h3><\/summary>/.exec(body)?.[1] ?? ''),
    answer: text(answer?.[2] ?? ''),
    claim: answer?.[1] ?? '',
  };
}

const FAQ_IDS = ['faq-crash', 'faq-ai', 'faq-data', 'faq-self-host'];

describe('FAQ and footer (REQ-402)', () => {
  it('REQ-402: answers the four questions people ask first, in order, each an accordion', () => {
    const ids = [...html.matchAll(/<div class="faq-item" id="([^"]+)">/g)].map((m) => m[1]);
    expect(ids).toEqual(FAQ_IDS);
    expect(faq('faq-crash').question).toMatch(/server crashes/);
    expect(faq('faq-ai').question).toMatch(/AI go off script/);
    expect(faq('faq-data').question).toMatch(/Who sees my data/);
    expect(faq('faq-self-host').question).toMatch(/host it yourself/);
    // The first answer is open, so the section never reads as a bare list of questions.
    expect(FAQ_IDS.map((id) => faq(id).open)).toEqual([true, false, false, false]);
    // Each answer carries its claim id; the proof itself is in docs/proof.md (D-3162).
    for (const id of FAQ_IDS) expect(faq(id).claim, id).toBe(` data-claim="${id}"`);
  });

  it('REQ-402: each answer leads with the plain answer and stays inside what Relay does', () => {
    expect(faq('faq-crash').answer).toMatch(/^The run picks up where it stopped\./);
    expect(faq('faq-crash').answer).toMatch(
      /a service that honours the key acted on it at most once/,
    );
    expect(faq('faq-ai').answer).toMatch(/^It can only choose from the options you set\./);
    expect(faq('faq-ai').answer).toMatch(/one more try/);
    expect(faq('faq-data').answer).toMatch(/^When you self-host, you do\./);
    expect(faq('faq-data').answer).toMatch(/your own Postgres/);
    expect(faq('faq-data').answer).toMatch(/hosted trial is a demo org on the project's server/);
    expect(faq('faq-self-host').answer).toContain('docker compose up');
    // compose's api refuses to start without a strong token, so the answer says to set one.
    expect(faq('faq-self-host').answer).toMatch(/RELAY_DEMO_TOKEN .*docker compose up/);
    for (const id of FAQ_IDS) {
      expect(faq(id).answer.split(/(?<=\.)\s/).length, id).toBeLessThanOrEqual(4);
    }
  });

  it('REQ-402: the Free block offers free self-hosting and a free hosted trial, and no paid tier', () => {
    const free = sectionOf('free');
    expect(text(/<h2 id="free-title">([\s\S]*?)<\/h2>/.exec(free)?.[1] ?? '')).toBe(
      'Open source and free to self-host, plus a free hosted trial',
    );
    const cards = [...free.matchAll(/<div class="free-card" id="([^"]+)">([\s\S]*?)<\/div>/g)];
    expect(
      cards.map((m) => [
        m[1],
        text(/<h3>([\s\S]*?)<\/h3>/.exec(m[2] ?? '')?.[1] ?? ''),
        text(/<p class="free-price">([\s\S]*?)<\/p>/.exec(m[2] ?? '')?.[1] ?? ''),
      ]),
    ).toEqual([
      ['free-self-host', 'Self-host', 'Free'],
      ['free-trial', 'Hosted trial', 'Free'],
    ]);
    expect(text(free)).not.toMatch(
      /[$€£]|per (month|year|seat|user)|\b(paid|upgrade|pro|team plan|business|enterprise)\b/i,
    );
    // Each card ends in its action (D-3154): Set it up opens the wiki's Setup, and the trial card
    // opens the wiki's Price section, since there is no public try page (D-3155).
    const actions = [...free.matchAll(/<a\s+class="([^"]+)"\s+href="([^"]+)"\s*>([^<]+)<\/a\s*>/g)];
    expect(actions.map((m) => [m[1], m[2], (m[3] ?? '').trim()])).toEqual([
      ['btn-link small primary', `${repo}/wiki/Setup`, 'Set it up'],
      ['btn-link small', `${repo}/wiki#price`, 'About the hosted trial'],
    ]);
  });

  it('REQ-402: the page closes on the commands that start it, ending in docker compose up', () => {
    const closing = sectionOf('closing');
    expect(html.indexOf('<section class="closing"')).toBeGreaterThan(
      html.indexOf('id="faq-title"'),
    );
    expect(html.indexOf('<section class="closing"')).toBeLessThan(html.indexOf('</main>'));
    const commands = (
      /<pre class="closing-code"><code>([\s\S]*?)<\/code><\/pre>/.exec(closing)?.[1] ?? ''
    )
      .split('\n')
      .map((line) => line.replace(/\s+#.*$/, ''));
    expect(commands).toEqual([
      `git clone ${repo}.git`,
      'cd relay',
      'cp .env.example .env',
      'docker compose up',
    ]);
    expect(text(closing)).toMatch(/RELAY_DEMO_TOKEN/);
    expect(closing).toContain(`href="${repo}/wiki/Setup"`);
  });

  it('REQ-402: the footer links docs, changelog, security and licence', () => {
    const foot = /<footer class="foot">([\s\S]*?)<\/footer>/.exec(html)?.[1] ?? '';
    const links = [...foot.matchAll(/<a href="([^"]+)"\s*>([^<]+)<\/a\s*>/g)].map((m) => [
      (m[2] ?? '').trim(),
      m[1] ?? '',
    ]);
    expect(Object.fromEntries(links)).toEqual({
      Docs: `${repo}/wiki`,
      Source: repo,
      Changelog: `${repo}/blob/main/CHANGELOG.md`,
      Security: `${repo}/security`,
      Licence: `${repo}/blob/main/LICENSE`,
      // The legal pages and the abuse address (REQ-784), checked in site.test.ts.
      Terms: '/terms.html',
      Privacy: '/privacy.html',
      'Acceptable use': '/acceptable-use.html',
      [ABUSE_ADDRESS]: `mailto:${ABUSE_ADDRESS}`,
    });
    expect(text(foot)).toContain('Apache-2.0');
  });
});

/** A storage stand-in that records what was kept. */
function memoryStore(start: Record<string, string> = {}): MotionStore & {
  readonly kept: Map<string, string>;
} {
  const kept = new Map(Object.entries(start));
  return {
    kept,
    getItem: (key) => kept.get(key) ?? null,
    setItem: (key, value) => {
      kept.set(key, value);
    },
    removeItem: (key) => {
      kept.delete(key);
    },
  };
}

/** A fresh page holding only the landing page's footer. */
function footerPage(): Document {
  const doc = document.implementation.createHTMLDocument('landing');
  doc.body.innerHTML = /<footer class="foot">[\s\S]*?<\/footer>/.exec(html)?.[0] ?? '';
  return doc;
}

describe('Reduce motion toggle (REQ-399)', () => {
  const button = (doc: Document): HTMLButtonElement | null =>
    doc.querySelector<HTMLButtonElement>('.foot button[data-motion-toggle]');

  it('REQ-399: the footer carries a Reduce motion toggle that stays hidden without the script', () => {
    const toggle = button(footerPage());
    expect(toggle?.textContent.trim()).toBe('Reduce motion');
    expect(toggle?.type).toBe('button');
    expect(toggle?.getAttribute('aria-pressed')).toBe('false');
    expect(toggle?.hidden).toBe(true);
  });

  it('REQ-399: a saved choice is applied before the entrances may run, and shows pressed', () => {
    const doc = footerPage();
    mountMotion(doc, memoryStore({ [MOTION_KEY]: 'reduce' }));
    expect(doc.documentElement.dataset['motion']).toBe('reduce');
    expect(doc.documentElement.classList.contains('motion-ready')).toBe(true);
    expect(button(doc)?.hidden).toBe(false);
    expect(button(doc)?.getAttribute('aria-pressed')).toBe('true');
  });

  it('REQ-399: pressing it reduces motion and saves that; pressing again clears both', () => {
    const doc = footerPage();
    const store = memoryStore();
    mountMotion(doc, store);
    expect(doc.documentElement.hasAttribute('data-motion')).toBe(false);
    expect(button(doc)?.getAttribute('aria-pressed')).toBe('false');
    button(doc)?.click();
    expect(doc.documentElement.dataset['motion']).toBe('reduce');
    expect(button(doc)?.getAttribute('aria-pressed')).toBe('true');
    expect(store.kept.get(MOTION_KEY)).toBe('reduce');
    button(doc)?.click();
    expect(doc.documentElement.hasAttribute('data-motion')).toBe(false);
    expect(button(doc)?.getAttribute('aria-pressed')).toBe('false');
    expect(store.kept.has(MOTION_KEY)).toBe(false);
  });

  it('REQ-399: with storage blocked the toggle still works for the visit', () => {
    const doc = footerPage();
    mountMotion(doc, null);
    button(doc)?.click();
    expect(doc.documentElement.dataset['motion']).toBe('reduce');
  });

  it('REQ-399: with storage full the toggle still reduces motion for the visit and shows pressed', () => {
    const doc = footerPage();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const full: MotionStore = {
      getItem: () => null,
      setItem: () => {
        throw new DOMException('full', 'QuotaExceededError');
      },
      removeItem: () => undefined,
    };
    mountMotion(doc, full);
    button(doc)?.click();
    expect(doc.documentElement.dataset['motion']).toBe('reduce');
    expect(button(doc)?.getAttribute('aria-pressed')).toBe('true');
    expect(warn).toHaveBeenCalled();
  });

  it('REQ-399: the hero entrances wait for the script, and the page setting stills the pointer parallax', () => {
    const motion = [
      ...css.matchAll(/@media \(prefers-reduced-motion: no-preference\) \{([\s\S]*?)\n\}/g),
    ]
      .map((m) => m[1] ?? '')
      .join('\n');
    for (const sel of ['.hero h1 .w', '.hero-stage .layer', '.run-rows i::before']) {
      expect(motion).toMatch(
        new RegExp(
          `:root:not\\(\\.motion-ready\\) ${sel.replace(/\./g, '\\.')}[,\\s][^}]*animation: none;`,
        ),
      );
    }
    expect(css).toMatch(/:root\[data-motion='reduce'\] \.layer \{\s*translate: none;/);
  });
});
