import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONSOLE_CSP_STRICT } from '../../../api/src/console.js';
import { OIDC_PRESETS } from '../../../api/src/lib/oidc-presets.js';
import { ABUSE_ADDRESS, LEGAL_PAGES } from '../../src/legal.js';
import { withSiteChrome } from '../../plugins/site-chrome.js';
import { siteConfig } from '../../vite.config.js';

const siteDir = fileURLToPath(new URL('../..', import.meta.url));
const repoDir = join(siteDir, '../..');
const outDir = mkdtempSync(join(tmpdir(), 'relay-site-'));
let html = '';
let templatesPage = '';
let assets: string[] = [];

beforeAll(async () => {
  await build({
    ...siteConfig,
    root: siteDir,
    configFile: false,
    logLevel: 'silent',
    build: { ...siteConfig.build, outDir, emptyOutDir: true },
  });
  html = readFileSync(join(outDir, 'index.html'), 'utf8');
  templatesPage = readFileSync(join(outDir, 'templates.html'), 'utf8');
  assets = readdirSync(join(outDir, 'assets'));
}, 120_000);

afterAll(() => {
  rmSync(outDir, { recursive: true, force: true });
});

describe('site app (REQ-390)', () => {
  it('REQ-390: builds static HTML and one stylesheet, with only the demo script', () => {
    expect(
      html
        .replace(/<[^>]+>/g, ' ')
        .replace(/&apos;/g, "'")
        .replace(/\s+/g, ' '),
    ).toContain("Automate the work that can't go wrong twice.");
    // The one script is the demo's (REQ-392): an external module, so deferred and CSP-safe.
    const scripts = [...html.matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toMatch(/^<script type="module" crossorigin src="\/assets\/[\w-]+\.js">$/);
    // The pages moved off the landing page share that one file (D-3055).
    for (const page of ['demo.html', 'templates.html']) {
      const tags = readFileSync(join(outDir, page), 'utf8').match(/<script\b[^>]*>/g);
      expect(tags, page).toEqual(scripts);
    }
    expect(html).not.toMatch(/<script\b[^>]*>[^<]+<\/script>/);
    expect(html).not.toMatch(/<style\b/);
    expect(html).not.toMatch(/\sstyle=/);
    expect(html).not.toMatch(/\son[a-z]+=/);
    expect(assets.filter((f) => f.endsWith('.css'))).toHaveLength(1);
    expect(assets.filter((f) => f.endsWith('.js'))).toHaveLength(1);
  });

  it('REQ-390: every page carries the landing header and footer from one source', () => {
    const pages = readdirSync(outDir).filter((f) => f.endsWith('.html'));
    expect(pages.length).toBeGreaterThanOrEqual(6);
    const chrome = (page: string) => {
      const built = readFileSync(join(outDir, page), 'utf8');
      expect(built, page).not.toMatch(/site-header|site-footer|account-links/);
      const header = /<header class="bar">[\s\S]*?<\/header>/.exec(built)?.[0] ?? '';
      const footer = /<footer class="foot">[\s\S]*?<\/footer>/.exec(built)?.[0] ?? '';
      return { header, footer };
    };
    // Same markup everywhere, apart from the current page's mark and the way back to sections.
    const same = (part: string): string =>
      part.replace(/ aria-current="page"/g, '').replace(/href="\/#/g, 'href="#');
    const home = chrome('index.html');
    expect(home.header).toContain('class="bar-inner"');
    expect(home.footer).toContain('data-motion-toggle');
    for (const page of pages) {
      const { header, footer } = chrome(page);
      expect(same(header), page).toBe(same(home.header));
      expect(same(footer), page).toBe(same(home.footer));
    }
    // Off the landing page, the section links lead back to it; Templates marks its own page.
    const templates = chrome('templates.html').header;
    expect(templates).toContain('href="/#story"');
    expect(templates).toContain('href="/#faq-title"');
    expect(templates).toContain('<a href="/templates.html" aria-current="page">Templates</a>');
    expect(home.header).toContain('href="#story"');
    expect(home.header).not.toContain('aria-current');
    // Script-free legal pages keep the motion toggle hidden: nothing there could unhide it.
    expect(chrome('terms.html').footer).toMatch(/data-motion-toggle[^>]*hidden/);
    expect(() => withSiteChrome('<body></body>', '/x.html')).toThrow(/site-header/);
  });

  it('REQ-390: templates and demo open with the landing page hero and close with the setup band', () => {
    // D-3152: one heading level, the landing's label, accent and lead, and the closing call.
    for (const page of ['templates.html', 'demo.html']) {
      const built = readFileSync(join(outDir, page), 'utf8');
      const main = /<main[\s\S]*?<\/main>/.exec(built)?.[0] ?? '';
      expect(main.match(/<h1\b/g), page).toHaveLength(1);
      const hero = /<section class="page-hero"[\s\S]*?<\/section>/.exec(main)?.[0] ?? '';
      expect(main.indexOf(hero), page).toBeLessThan(main.indexOf('<h2'));
      expect(hero, page).toMatch(/^<section class="page-hero" aria-labelledby="([\w-]+)">/);
      expect(hero, page).toMatch(/<p class="label">[^<]+<\/p>/);
      expect(hero, page).toMatch(/<h1 id="[\w-]+">[\s\S]*<em>[\s\S]*<\/em>\s*<\/h1>/);
      expect(hero, page).toMatch(/<p class="lead">/);
      // Only the hero is named by the headline, so no two regions share a name.
      const id = /aria-labelledby="([\w-]+)"/.exec(hero)?.[1] ?? '';
      expect(main.split(`aria-labelledby="${id}"`), page).toHaveLength(2);
      // Its grid and glow are pseudo-elements: no decoration element, so nothing to read.
      expect(hero, page).not.toMatch(/aria-hidden|hero-bg|hero-glow/);
      // The closing band is the last section, with the commands and its two actions.
      const sections = [...main.matchAll(/<section class="([^"]+)"/g)].map((m) => m[1]);
      expect(sections.at(-1), page).toBe('closing');
      const closing = /<section class="closing"[\s\S]*?<\/section>/.exec(main)?.[0] ?? '';
      expect(closing).toContain('Run it on your own machine');
      expect(closing).toContain('docker compose up');
      // The same commands as the landing page's closing call.
      const code = (doc: string): string =>
        /<pre class="closing-code">[\s\S]*?<\/pre>/.exec(doc)?.[0] ?? '';
      expect(code(closing), page).toBe(code(readFileSync(join(outDir, 'index.html'), 'utf8')));
      expect(code(closing)).not.toBe('');
      expect(
        [...closing.matchAll(/<a class="([^"]+)" href="([^"]+)"\s*>([^<]+)<\/a/g)].map((m) => [
          m[1],
          m[2],
          (m[3] ?? '').trim(),
        ]),
      ).toEqual([
        ['btn-link primary', 'https://github.com/geopjinfo/relay/wiki/Setup', 'Read the setup'],
        ['btn-link', 'https://github.com/geopjinfo/relay', 'See the source'],
      ]);
    }
    // The legal pages take the plain head: label, headline and version, no grid or glow.
    for (const page of ['terms.html', 'privacy.html', 'acceptable-use.html']) {
      const built = readFileSync(join(outDir, page), 'utf8');
      expect(built, page).toMatch(
        /<header class="page-hero plain">\s*<p class="label">Legal<\/p>\s*<h1/,
      );
    }
  });

  it('REQ-390: every block action on every page is a button', () => {
    // D-3154: the link that ends a card, cell, band item or closing call is a button.
    const BLOCKS =
      /<(li|div|section)\b[^>]*class="(free-card|security-cell|use-case|template-card|closing)\b[^"]*"[^>]*>/g;
    let seen = 0;
    for (const page of readdirSync(outDir).filter((f) => f.endsWith('.html'))) {
      const built = readFileSync(join(outDir, page), 'utf8');
      const blocks = [...built.matchAll(BLOCKS)].map((m) => {
        // The block runs to its own closing tag, past any lists nested inside it.
        const tag = m[1] ?? '';
        const at = new RegExp(`<${tag}\\b|</${tag}>`, 'g');
        at.lastIndex = m.index + m[0].length;
        let depth = 1;
        let end = built.length;
        for (let t = at.exec(built); t !== null; t = at.exec(built)) {
          depth += t[0].startsWith('</') ? -1 : 1;
          if (depth === 0) {
            end = t.index;
            break;
          }
        }
        return [m[2] ?? '', built.slice(m.index, end)] as const;
      });
      // Band items are the measured list's own items.
      const band = /<ul class="band-list">([\s\S]*?)<\/ul>/.exec(built)?.[1] ?? '';
      const items = band.split('</li>').filter((li) => li.includes('<a'));
      for (const [kind, body] of [...blocks, ...items.map((li) => ['band item', li] as const)]) {
        const links = [...body.matchAll(/<a\b[^>]*>/g)].map((m) => m[0]);
        if (links.length === 0) continue;
        seen += 1;
        expect(links.at(-1), `${page} ${kind}`).toMatch(/class="btn-link\b/);
      }
    }
    // The landing's three use cases, six cells, two price cards, three band items and the
    // closing call, plus the two sub-pages' closing calls.
    expect(seen).toBe(17);
  });

  it('REQ-390: no site link points at the README', () => {
    for (const page of readdirSync(outDir).filter((f) => f.endsWith('.html'))) {
      const built = readFileSync(join(outDir, page), 'utf8');
      expect(built, page).not.toMatch(/github\.com\/geopjinfo\/relay#/);
      expect(built, page).not.toContain('README');
    }
  });

  it('REQ-390: the site Docs links point at the wiki, never at the README', () => {
    for (const page of readdirSync(outDir).filter((f) => f.endsWith('.html'))) {
      const built = readFileSync(join(outDir, page), 'utf8');
      const docs = [
        ...built.matchAll(/<a\b[^>]*href="([^"]+)"[^>]*>\s*(?:Docs|Read the docs)\s*<\/a\s*>/g),
      ];
      expect(docs.length, page).toBeGreaterThanOrEqual(2);
      for (const m of docs) expect(m[1], page).toBe('https://github.com/geopjinfo/relay/wiki');
    }
  });

  it('REQ-594: the site has no proof page, no Proof links and no requirement or grading words', () => {
    // The proof is docs/proof.md, linked from the README; the site reads as the product (D-3162).
    const pages = readdirSync(outDir).filter((f) => f.endsWith('.html'));
    expect(pages).toEqual(
      expect.arrayContaining(['index.html', 'demo.html', 'templates.html', 'terms.html']),
    );
    expect(pages).not.toContain('proof.html');
    for (const page of pages) {
      const built = readFileSync(join(outDir, page), 'utf8');
      expect(built, page).not.toContain('proof.html');
      expect(built, page).not.toMatch(/>\s*Proof\s*</);
      expect(built, page).not.toMatch(/REQ-\d+/);
      expect(built, page).not.toMatch(/gate:graded|\bgraded\b|capstone|assignment|reviewer/i);
    }
  });

  it('REQ-392: the demo script stays under 30 KB gzip and pulls in nothing but motion/mini', () => {
    const [script = ''] = assets.filter((f) => f.endsWith('.js'));
    const code = readFileSync(join(outDir, 'assets', script));
    expect(gzipSync(code).length).toBeLessThan(30 * 1024);
    // The recorder and the simulator are test-only; the page ships the recording alone.
    expect(code.toString()).not.toMatch(/node_catalog|@relay\/sandbox|loadCatalogs/);
  });

  it('REQ-390: everything the page loads is a same-origin file, never data: or another host', () => {
    // Links to the docs may leave the site; resources (stylesheets, images, fonts) never do.
    // A canonical link names the page's own address; it fetches nothing.
    for (const m of html.matchAll(
      /<(?:link|img|script|source|iframe)\b(?![^>]*rel="canonical")[^>]*\s(?:src|href|srcset)="([^"]+)"/g,
    )) {
      // Hashed build output, a console screenshot copied from public/ (REQ-398), or a template
      // thumbnail the showcase plugin copies from templates/ (REQ-395).
      expect(m[1]).toMatch(/^\/(assets|shots|templates)\/[^/\s,]+$/);
      expect(existsSync(join(outDir, m[1] ?? '')), m[1]).toBe(true);
    }
    const css = assets
      .filter((f) => f.endsWith('.css'))
      .map((f) => readFileSync(join(outDir, 'assets', f), 'utf8'))
      .join('\n');
    const urls = [...css.matchAll(/url\(\s*["']?([^"')]+)/g)].map((m) => m[1] ?? '');
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) expect(url).toMatch(/^\/assets\/[^/]+\.woff2$/);
    for (const url of urls) expect(assets).toContain(url.replace('/assets/', ''));
  });

  it('REQ-395: every template card’s thumbnail ships beside the page', () => {
    const images = [...templatesPage.matchAll(/\ssrc="\/templates\/([a-z0-9_-]+)\.svg"/g)].map(
      (m) => m[1] ?? '',
    );
    expect(images.length).toBeGreaterThan(20);
    for (const id of images) {
      expect(readFileSync(join(outDir, 'templates', `${id}.svg`), 'utf8')).toMatch(/^<svg /);
    }
  });

  it('REQ-390: uses the console tokens, so the brand is the same', () => {
    const css = assets
      .filter((f) => f.endsWith('.css'))
      .map((f) => readFileSync(join(outDir, 'assets', f), 'utf8'))
      .join('\n');
    const consoleTokens = readFileSync(join(repoDir, 'apps/console/src/styles/tokens.css'), 'utf8');
    const tokens = [...consoleTokens.matchAll(/(--[a-z-]+):\s*(#[0-9a-f]{6});/g)];
    expect(tokens.length).toBeGreaterThan(20);
    for (const m of tokens) {
      const name = m[1] ?? '';
      const hex = m[2] ?? '';
      // The minifier writes #ffffff as #fff, so either spelling is the same colour.
      const short = /^#(.)\1(.)\2(.)\3$/.exec(hex);
      const forms = [
        hex,
        ...(short === null ? [] : [`#${short[1] ?? ''}${short[2] ?? ''}${short[3] ?? ''}`]),
      ];
      expect(
        forms.some((f) => css.includes(`${name}:${f}`)),
        `${name}: ${hex}`,
      ).toBe(true);
    }
  });

  it('REQ-390: Caddy sends the console strict CSP, sets no cookie and serves only the build', () => {
    // Comments may talk about cookies; the directives must not set one.
    const caddy = readFileSync(join(siteDir, 'Caddyfile'), 'utf8').replace(/#.*$/gm, '');
    expect(caddy).toContain(`Content-Security-Policy "${CONSOLE_CSP_STRICT}"`);
    expect(caddy).not.toMatch(/Set-Cookie|cookie/i);
    expect(caddy).toMatch(/root \* \/srv/);
    expect(caddy).toMatch(/file_server/);
    // The retired proof page sends old links home rather than to a 404 (D-3163).
    expect(caddy).toMatch(/redir \/proof\.html \/ 301/);
    expect(caddy).not.toMatch(/reverse_proxy/);
    expect(caddy).toMatch(/X-Content-Type-Options nosniff/);
    expect(caddy).toMatch(/Referrer-Policy no-referrer/);
    expect(caddy).toMatch(/Cross-Origin-Opener-Policy same-origin/);
    expect(caddy).toMatch(/-Server/);
    expect(caddy).toMatch(/admin off/);
    expect(caddy).toMatch(/header @hashed Cache-Control "public, max-age=31536000, immutable"/);
    // Every feature the page doesn't use is closed, and no retired feature name is sent.
    const policy = /Permissions-Policy "([^"]+)"/.exec(caddy)?.[1] ?? '';
    for (const feature of ['camera', 'microphone', 'geolocation', 'payment', 'usb', 'autoplay']) {
      expect(policy).toContain(`${feature}=()`);
    }
    expect(policy).not.toContain('interest-cohort');
    // Error answers carry the same headers: handle_errors imports the shared set.
    expect(caddy).toMatch(/handle_errors \{\s*import headers/);
    expect(caddy).toMatch(/:8080 \{\s*import headers/);
  });

  it('REQ-390: compose runs it only with --profile site, from pinned images', () => {
    const compose = readFileSync(join(repoDir, 'compose.yaml'), 'utf8');
    const start = compose.indexOf('\n  site:\n');
    expect(start).toBeGreaterThan(-1);
    const rest = compose.slice(start + 1);
    const next = rest.slice(1).search(/\n {2}[a-z][\w-]*:\n/);
    const service = next === -1 ? rest : rest.slice(0, next + 1);
    expect(service).toMatch(/profiles: \["site"\]/);
    expect(service).toMatch(/dockerfile: apps\/site\/Dockerfile/);
    expect(service).toMatch(/127\.0\.0\.1:8085:8080/);
    expect(service).toMatch(/<<: \*app/);
    const dockerfile = readFileSync(join(siteDir, 'Dockerfile'), 'utf8');
    for (const m of dockerfile.matchAll(/^ARG [A-Z_]+_IMAGE=(\S+)$/gm)) {
      expect(m[1]).toMatch(/:[\w.-]+@sha256:[0-9a-f]{64}$/);
    }
  });

  it('REQ-485: the site image carries LICENSE, NOTICE and THIRD_PARTY_NOTICES.md', () => {
    const dockerfile = readFileSync(join(siteDir, 'Dockerfile'), 'utf8');
    const runtime = dockerfile.slice(dockerfile.lastIndexOf('\nFROM '));
    expect(runtime).toContain(
      'COPY --from=build /src/LICENSE /src/NOTICE /src/THIRD_PARTY_NOTICES.md /relay/',
    );
  });
});

describe('legal pages (REQ-784)', () => {
  const built = (path: string): string => readFileSync(join(outDir, path), 'utf8');
  const mailto = `<a href="mailto:${ABUSE_ADDRESS}">${ABUSE_ADDRESS}</a>`;
  const footerOf = (doc: string): string =>
    /<footer class="foot">([\s\S]*?)<\/footer>/.exec(doc)?.[1] ?? '';
  // The words a reader sees in a page's main column, tags dropped and spaces collapsed.
  const prose = (path: string): string =>
    (/<main[\s\S]*?<\/main>/.exec(built(path))?.[0] ?? '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ');
  const source = (path: string): string => readFileSync(join(repoDir, path), 'utf8');

  it.each(LEGAL_PAGES.map((p) => [p.path, p] as const))(
    'REQ-784: %s builds with its title, version and date, and loads nothing but its own files',
    (path, page) => {
      const doc = built(path);
      expect(doc).toMatch(new RegExp(`<h1[^>]*>${page.title}</h1>`));
      expect(doc).toContain(`Version ${page.version}`);
      expect(doc).toContain(`<time datetime="${page.version}">`);
      // The strict CSP allows no inline script or style and nothing from another origin.
      expect(doc).not.toMatch(/<script\b|<style\b|\sstyle=|\son[a-z]+=/);
      // Every file the page loads is its own; a canonical link names the page and loads nothing.
      const loads = [...doc.matchAll(/<(?:link|img|script)\b[^>]*>/g)]
        .map((m) => m[0])
        .filter((tag) => !/rel="canonical"/.test(tag));
      for (const tag of loads) expect(tag, tag).toMatch(/\s(?:href|src)="\/(?!\/)/);
    },
  );

  it.each(LEGAL_PAGES.map((p) => [p.path, p] as const))(
    "REQ-784: %s's footer links all three pages, marks itself current and shows the abuse address",
    (path, page) => {
      const footer = footerOf(built(path));
      const links = [...footer.matchAll(/<a href="([^"]+)"( aria-current="page")?>([^<]+)<\/a>/g)];
      // The shared footer (D-3150): the landing page's links, then the three legal pages.
      const legal = links.filter(
        (m) => (m[1] ?? '').startsWith('/') || (m[1] ?? '').startsWith('mailto:'),
      );
      expect(legal.map((m) => [m[1], m[3], m[2] !== undefined])).toEqual([
        ...LEGAL_PAGES.map((p) => [p.path, p.label, p.id === page.id]),
        [`mailto:${ABUSE_ADDRESS}`, ABUSE_ADDRESS, false],
      ]);
      expect(links.filter((m) => m[2] !== undefined)).toHaveLength(1);
      expect(footer).toContain('<nav aria-label="Footer">');
    },
  );

  it('REQ-784: the Caddyfile sends the strict CSP on every path, legal pages included', () => {
    const caddy = readFileSync(join(siteDir, 'Caddyfile'), 'utf8').replace(/#.*$/gm, '');
    const site = /:8080 \{([\s\S]*)\}\s*$/.exec(caddy)?.[1] ?? '';
    // The header set is imported at the top of the one site block, not under a path matcher.
    expect(site).toMatch(/^\s*import headers\n/);
    // The CSP belongs to the imported (headers) snippet, not to some other block of the file.
    const snippet = /^\(headers\) \{\n([\s\S]*?)\n\}$/m.exec(caddy)?.[1] ?? '';
    expect(snippet).toContain(`Content-Security-Policy "${CONSOLE_CSP_STRICT}"`);
  });

  it('REQ-784: the landing page footer links each legal page and the abuse address', () => {
    const footer = footerOf(html);
    for (const page of LEGAL_PAGES) {
      expect(footer).toMatch(new RegExp(`<a href="${page.path}">${page.label}</a>`));
    }
    expect(footer).toContain(mailto);
  });

  it('REQ-784: the acceptable use page says where to report abuse', () => {
    const main = /<main[\s\S]*?<\/main>/.exec(built('acceptable-use.html'))?.[0] ?? '';
    expect(main).toContain(mailto);
  });

  it('REQ-784: the terms name an individual operator, no warranty and no service level', () => {
    const terms = prose('terms.html');
    expect(terms).toContain('George Joseph runs it, as an individual');
    expect(terms).toContain('there is no company behind it');
    expect(terms).toContain('There is no service level');
    expect(terms).toContain('without warranty of any kind');
    expect(terms).toMatch(/Don’t run production workloads/);
    expect(terms).toMatch(/Don’t send it sensitive personal data/);
  });

  it('REQ-784: the privacy notice lists every cookie the api sets, and no other', () => {
    // Every cookie name in the api and contract sources, so a new cookie anywhere fails here.
    const files = ['apps/api/src', 'packages/contract/src'].flatMap((dir) =>
      readdirSync(join(repoDir, dir), { recursive: true, encoding: 'utf8' })
        .filter((f) => f.endsWith('.ts'))
        .map((f) => join(dir, f)),
    );
    expect(files.length).toBeGreaterThan(50);
    const set = new Set(
      files.flatMap((f) =>
        [...source(f).matchAll(/['"`](__Host-relay_\w+)['"`]/g)].map((m) => m[1]),
      ),
    );
    const listed = new Set([...prose('privacy.html').matchAll(/__Host-\w+/g)].map((m) => m[0]));
    expect(set.size).toBe(7);
    expect(listed).toEqual(set);
  });

  it('REQ-784, REQ-722: the sign-in providers named are the OIDC presets and personal Google and GitHub', () => {
    const names: Record<(typeof OIDC_PRESETS)[number], string> = {
      google: 'Google',
      entra: 'Microsoft Entra ID',
      okta: 'Okta',
    };
    const privacy = prose('privacy.html');
    for (const preset of OIDC_PRESETS) expect(privacy).toContain(names[preset]);
    // Personal Google and GitHub sign-in (REQ-722) keeps the account id and verified email.
    expect(privacy).toMatch(
      /Google or\s+GitHub account, it keeps that account’s id and its verified email/,
    );
    expect(privacy).not.toMatch(/GitHub login/i);
  });

  it('REQ-784: the request log statement matches what the api logs', () => {
    expect(source('apps/api/src/app.ts')).toMatch(/ip: request\.ip/);
    expect(source('apps/api/src/observability/security-events.ts')).toMatch(/client_ip: req\.ip/);
    const privacy = prose('privacy.html');
    expect(privacy).toMatch(/Request logs: [^.]*client IP address/);
    expect(privacy).toMatch(/Security events[^.]*client IP address/);
  });

  it("REQ-784: AI steps are said to use the operator's model key, and prompt capture is listed", () => {
    // The worker can't start without the operator's key, so no page may say it is never used.
    expect(source('apps/worker/src/config.ts')).toMatch(/AI_API_KEY: z\.string\(\)\.min\(1\)/);
    for (const page of LEGAL_PAGES) {
      expect(prose(page.path.slice(1)), page.path).not.toMatch(/key is never used/);
    }
    expect(prose('privacy.html')).toContain('the operator’s own model key');
    expect(prose('terms.html')).toContain('using the operator’s model key');
    expect(prose('privacy.html')).toMatch(/prompt capture is off by default/);
  });

  it('REQ-784: the page counting statement names every field the analytics log keeps', () => {
    const on = readFileSync(join(siteDir, 'analytics/on.caddy'), 'utf8');
    for (const field of ['remote_ip', 'client_ip', 'headers', 'host']) {
      expect(on).toContain(`request>${field} delete`);
    }
    expect(prose('privacy.html')).toContain(
      'the time, how long the answer took, the method, the path without its query string and the status',
    );
  });

  it('REQ-784: controls not built yet are named as planned', () => {
    const privacy = prose('privacy.html');
    const planned = /Planned, not built yet (.*?) Your choices/.exec(privacy)?.[1] ?? '';
    for (const control of [
      'data export',
      'account deletion',
      'terms you accepted',
      'support access',
    ]) {
      expect(planned).toContain(control);
    }
    expect(privacy).not.toMatch(/From the account settings you can/);
    expect(privacy).not.toMatch(/7-day grace period/);
  });

  it("REQ-784: sessions keep the browser's user agent, and the notice says so", () => {
    expect(source('packages/db/migrations/0007_local_login.sql')).toMatch(
      /CREATE TABLE sessions \((?:(?!\n\);)[\s\S])*\n\s+user_agent\s+text\b/,
    );
    expect(source('apps/api/src/routes/auth-routes.ts')).toMatch(/req\.headers\['user-agent'\]/);
    expect(source('apps/api/src/services/login-service.ts')).toMatch(
      /userAgent: opts\.userAgent\?\.slice\(0, MAX_USER_AGENT\)/,
    );
    expect(prose('privacy.html')).toMatch(/Sign-in sessions: [^.]*your browser’s user agent/);
  });

  it('REQ-784: a password account keeps a TOTP secret, encrypted under a secrets key, and the notice says so', () => {
    expect(source('packages/db/migrations/0007_local_login.sql')).toMatch(
      /CREATE TABLE user_credentials \((?:(?!\n\);)[\s\S])*\n\s+totp_secret\s+bytea\b/,
    );
    expect(source('packages/db/migrations/0032_sealed_totp.sql')).toMatch(
      /ADD COLUMN totp_sealed bytea/,
    );
    // Created with every password account in an org that asks for two-step (D-3235), and sealed
    // only when a KEK is configured.
    expect(source('apps/api/src/services/user-admin-service.ts')).toMatch(
      /createLocal\(req, \(userId\) => vault\.seal\(userId, secret\)\)/,
    );
    expect(source('apps/api/src/lib/totp-vault.ts')).toMatch(
      /if \(sealer === null\) return \{ kind: 'raw', secret \}/,
    );
    const privacy = prose('privacy.html');
    expect(privacy).toMatch(
      /Your account: [^.]*the secret behind your authenticator app’s one-time codes/,
    );
    // Or set up later from the account page (REQ-725), sealed the same way.
    expect(source('apps/api/src/services/totp-enrolment-service.ts')).toMatch(
      /deps\.vault\.seal\(user\.id, secret\)/,
    );
    expect(privacy).toMatch(
      /second factor is set up when a password account is created, or later from your account page, and the secret is encrypted when the install has a secrets key configured/,
    );
    expect(privacy).not.toMatch(/no second factor|no two-factor/i);
  });

  it("REQ-784: prompt capture is described as each workspace's own switch, as the gateway decides it", () => {
    expect(source('apps/prism-lite/src/services/gateway-service.ts')).toMatch(
      /each workspace's own switch decides, so one workspace can't turn on another's capture/,
    );
    const privacy = prose('privacy.html');
    expect(privacy).toMatch(
      /Each workspace has its own switch, which an owner or admin of that workspace sets/,
    );
    expect(privacy).toMatch(/up to 30/);
    expect(privacy).not.toMatch(/one switch for the whole AI gateway/);
  });

  it('REQ-784: one version per document, as a date', () => {
    expect(LEGAL_PAGES.map((p) => p.id)).toEqual(['terms', 'privacy', 'acceptable-use']);
    for (const page of LEGAL_PAGES) expect(page.version).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
