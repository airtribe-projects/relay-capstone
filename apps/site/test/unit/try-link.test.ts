import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { withSiteChrome } from '../../plugins/site-chrome.js';
import {
  consoleUrl,
  consoleUrlOf,
  tryUrl,
  withAccountLinks,
  withTryLink,
} from '../../plugins/try-link.js';

const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
// The page as built: the shared header, with its account-links marker, in place (D-3150).
const html = withSiteChrome(read('../../index.html'), '/index.html');
const CONSOLE = 'https://demo.relay.example/console/';
const TRY = 'https://demo.relay.example/console/#/try';

const ctaLabels = (out: string): string[] => {
  const cta = /<p class="cta">([\s\S]*?)<\/p>/.exec(out)?.[1] ?? '';
  return [...cta.matchAll(/>([^<>]+)<\/a\s*>/g)].map((m) => (m[1] ?? '').trim());
};

describe('links into a hosted console (REQ-486)', () => {
  it('REQ-486: with no console named, the hero keeps its two calls to action and no marker', () => {
    expect(consoleUrl({})).toBeNull();
    expect(consoleUrl({ RELAY_SITE_CONSOLE_URL: ' ', RELAY_SITE_TRY_URL: ' ' })).toBeNull();
    const out = withTryLink(html, null);
    expect(out).not.toContain('try-link');
    expect(out).not.toContain('See it live');
    expect(ctaLabels(out)).toEqual(['See it run', 'Read the docs']);
  });

  it('REQ-486: with a console named, the hero links See it live to its sign-in page, and never to a try page', () => {
    const out = withTryLink(html, consoleUrl({ RELAY_SITE_CONSOLE_URL: CONSOLE }));
    expect(ctaLabels(out)).toEqual(['See it run', 'See it live', 'Read the docs']);
    expect(out).toContain(`<a class="btn-link" href="${CONSOLE}">See it live</a>`);
    expect(out).not.toContain('#/try');
    expect(out).not.toContain('Try it');
  });

  it('REQ-486: with no console named, the header has no Sign in or Sign up and no marker', () => {
    const out = withTryLink(html, null);
    expect(out).not.toContain('account-links');
    expect(out).not.toContain('Sign in');
    expect(out).not.toContain('Sign up');
  });

  it("REQ-486: with a console named, the header's Sign in and Sign up open that console", () => {
    const out = withTryLink(html, consoleUrl({ RELAY_SITE_CONSOLE_URL: CONSOLE }));
    const nav = /<nav aria-label="Site">([\s\S]*?)<\/nav>/.exec(out)?.[1] ?? '';
    const links = [...nav.matchAll(/<a[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map((m) => [
      (m[2] ?? '').trim(),
      m[1],
    ]);
    expect(links).toEqual([
      ['How it works', '#story'],
      ['Questions', '#faq-title'],
      ['Templates', '/templates.html'],
      ['Docs', 'https://github.com/geopjinfo/relay/wiki'],
      ['Source', 'https://github.com/geopjinfo/relay'],
      ['Sign in', CONSOLE],
      ['Sign up', `${CONSOLE}#/signup`],
    ]);
  });

  it('REQ-486: a console address with $ patterns in its path is linked literally', () => {
    const target = consoleUrl({ RELAY_SITE_CONSOLE_URL: "https://console.example/$&/$'/" });
    expect(target).toBe("https://console.example/$&/$'/");
    const out = withTryLink(html, target);
    expect(out).toContain(
      `<a class="btn-link" href="https://console.example/$&amp;/$'/">See it live</a>`,
    );
    expect(out).toContain(
      `<a class="nav-btn" href="https://console.example/$&amp;/$'/">Sign in</a>`,
    );
    expect(out).toContain(`href="https://console.example/$&amp;/$'/#/signup">Sign up</a>`);
  });

  it('REQ-486: every other page gets Sign in and Sign up in its shared header, and no See it live', () => {
    for (const page of ['terms.html', 'templates.html', 'demo.html']) {
      const source = withSiteChrome(read(`../../${page}`), `/${page}`);
      const out = withAccountLinks(source, CONSOLE);
      expect(out, page).toContain(`<a class="nav-btn" href="${CONSOLE}">Sign in</a>`);
      expect(out, page).toContain(
        `<a class="nav-btn primary" href="${CONSOLE}#/signup">Sign up</a>`,
      );
      expect(out, page).not.toContain('See it live');
      expect(withAccountLinks(source, null), page).not.toMatch(/account-links|Sign in/);
    }
  });

  it('REQ-486: an older build that sets only RELAY_SITE_TRY_URL links the console that page belongs to', () => {
    expect(consoleUrl({ RELAY_SITE_TRY_URL: TRY })).toBe(CONSOLE);
    // The console URL wins when both are set.
    expect(
      consoleUrl({
        RELAY_SITE_CONSOLE_URL: 'https://other.relay.example/',
        RELAY_SITE_TRY_URL: TRY,
      }),
    ).toBe('https://other.relay.example/');
    expect(consoleUrlOf('https://demo.relay.example:8443/#/try')).toBe(
      'https://demo.relay.example:8443/',
    );
  });

  it('REQ-486: refuses a console address that is not a plain https page ending in a slash', () => {
    for (const bad of [
      'http://demo.relay.example/console/',
      'https://demo.relay.example/console',
      'https://user:pw@demo.relay.example/console/',
      'https://demo.relay.example/console/?x=1',
      'https://demo.relay.example/console/#/try',
      'javascript:alert(1)//',
    ]) {
      expect(() => consoleUrl({ RELAY_SITE_CONSOLE_URL: bad }), bad).toThrow(
        /RELAY_SITE_CONSOLE_URL/,
      );
    }
    for (const bad of [
      'http://demo.relay.example/console/#/try',
      'https://demo.relay.example/console/',
      'https://demo.relay.example/console/?x=1#/try',
    ]) {
      expect(() => tryUrl({ RELAY_SITE_TRY_URL: bad }), bad).toThrow(/RELAY_SITE_TRY_URL/);
    }
  });

  it('REQ-486: the build reads the console address, and the image takes both as build arguments', () => {
    expect(read('../../vite.config.ts')).toMatch(
      /plugins: \[\s*siteChrome\(\),\s*tryLink\(consoleUrl\(\)\)/,
    );
    const docker = read('../../Dockerfile');
    expect(docker).toMatch(/^ARG RELAY_SITE_CONSOLE_URL=$/m);
    expect(docker).toMatch(/^ARG RELAY_SITE_TRY_URL=$/m);
    expect(docker).toContain('RELAY_SITE_CONSOLE_URL="$RELAY_SITE_CONSOLE_URL"');
    expect(docker).toContain('RELAY_SITE_TRY_URL="$RELAY_SITE_TRY_URL" pnpm');
  });
});
