import type { Plugin } from 'vite';

/*
 * One header and one footer for every page (REQ-390, D-3150): the landing page's, written once
 * here and placed where a page has `<!-- site-header -->` and `<!-- site-footer -->`. A page
 * without either marker fails the build, so no page can drift back to a bare wordmark.
 */

export const HEADER_MARKER = '<!-- site-header -->';
export const FOOTER_MARKER = '<!-- site-footer -->';

const REPO = 'https://github.com/geopjinfo/relay';
/** The docs a visitor reads are the wiki, never the README (D-3151). */
export const WIKI = `${REPO}/wiki`;

const current = (on: boolean): string => (on ? ' aria-current="page"' : '');

/** The header: wordmark, the section links, Templates, Docs, Source and the account links. */
export function siteHeader(path: string): string {
  // On the landing page the section links stay in the page; elsewhere they lead back to it.
  const home = path === '/index.html' ? '' : '/';
  return `<header class="bar">
      <div class="bar-inner">
        <a class="wordmark" href="/" aria-label="Relay home"
          ><svg viewBox="0 0 48 48" width="22" height="22" aria-hidden="true" focusable="false">
            <rect x="4" y="4" width="40" height="40" rx="2" />
            <path d="M12 32H24V24H36V21" />
            <rect class="fill" x="8.5" y="28.5" width="7" height="7" />
            <rect class="fill" x="20.5" y="20.5" width="7" height="7" />
            <rect class="end" x="32.5" y="12.5" width="7" height="7" /></svg
          >relay<span class="cursor" aria-hidden="true"></span
        ></a>
        <nav aria-label="Site">
          <a class="nav-section" href="${home}#story">How it works</a>
          <a class="nav-section" href="${home}#faq-title">Questions</a>
          <a href="/templates.html"${current(path === '/templates.html')}>Templates</a>
          <a href="${WIKI}" data-cta="nav-docs">Docs</a>
          <a href="${REPO}" data-cta="nav-source">Source</a>
          <!-- account-links -->
        </nav>
      </div>
    </header>`;
}

/** The footer: its links, the licence line, the abuse address and the Reduce motion toggle. */
export function siteFooter(path: string): string {
  const legal = (href: string, label: string): string =>
    `<li><a href="${href}"${current(path === href)}>${label}</a></li>`;
  // The toggle stays hidden until the page's script shows it, so script-free pages never show it.
  return `<footer class="foot">
      <nav aria-label="Footer">
        <ul>
          <li><a href="${WIKI}">Docs</a></li>
          <li><a href="${REPO}">Source</a></li>
          <li><a href="${REPO}/blob/main/CHANGELOG.md">Changelog</a></li>
          <li><a href="${REPO}/security">Security</a></li>
          <li><a href="${REPO}/blob/main/LICENSE">Licence</a></li>
          ${legal('/terms.html', 'Terms')}
          ${legal('/privacy.html', 'Privacy')}
          ${legal('/acceptable-use.html', 'Acceptable use')}
        </ul>
      </nav>
      <p>Relay is open source under the Apache-2.0 licence.</p>
      <p>Report abuse: <a href="mailto:info@georgepj.me">info@georgepj.me</a></p>
      <div class="motion-pref">
        <button type="button" class="motion-toggle" data-motion-toggle aria-pressed="false" hidden>
          Reduce motion
        </button>
      </div>
    </footer>`;
}

/** A page with its two markers replaced; `path` is the page's own, such as `/templates.html`. */
export function withSiteChrome(html: string, path: string): string {
  for (const marker of [HEADER_MARKER, FOOTER_MARKER]) {
    if (html.split(marker).length !== 2) throw new Error(`${path} needs exactly one ${marker}`);
  }
  // Functions, so a `$` in the markup is never read as a replacement pattern.
  return html
    .replace(HEADER_MARKER, () => siteHeader(path))
    .replace(FOOTER_MARKER, () => siteFooter(path));
}

export function siteChrome(): Plugin {
  return {
    name: 'relay-site-chrome',
    transformIndexHtml: {
      order: 'pre',
      handler: (html, ctx) => withSiteChrome(html, ctx.path),
    },
  };
}
