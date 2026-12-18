import type { Plugin } from 'vite';

/*
 * The links into a hosted console (REQ-486, D-3042): the hero's "See it live" and the header's
 * Sign in and Sign up, only when the build names a console. RELAY_SITE_CONSOLE_URL names it; a
 * build that still sets the older RELAY_SITE_TRY_URL gets the console that try page belongs to.
 * Without either the page keeps its two calls to action, so a build never links to a console
 * that doesn't exist.
 */

const MARKER = '<!-- try-link -->';
const ACCOUNT_MARKER = '<!-- account-links -->';

/** The older trial page's address from RELAY_SITE_TRY_URL, or null when unset or empty. */
export function tryUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env.RELAY_SITE_TRY_URL?.trim() ?? '';
  if (value === '') return null;
  const url = URL.canParse(value) ? new URL(value) : undefined;
  const ok =
    url !== undefined &&
    url.protocol === 'https:' &&
    url.username === '' &&
    url.password === '' &&
    url.search === '' &&
    url.hash === '#/try';
  if (!ok) {
    throw new Error(`RELAY_SITE_TRY_URL must be an https URL ending in #/try, got "${value}"`);
  }
  return url.href;
}

/** The console the try page belongs to: the same address with its `#/try` fragment dropped. */
export function consoleUrlOf(tryPage: string): string {
  const url = new URL(tryPage);
  url.hash = '';
  return url.href;
}

/**
 * The console's sign-in page from RELAY_SITE_CONSOLE_URL, else from RELAY_SITE_TRY_URL, else
 * null. It must be an https page with no credentials, query or fragment, ending in a slash.
 */
export function consoleUrl(env: NodeJS.ProcessEnv = process.env): string | null {
  const value = env.RELAY_SITE_CONSOLE_URL?.trim() ?? '';
  if (value === '') {
    const tryPage = tryUrl(env);
    return tryPage === null ? null : consoleUrlOf(tryPage);
  }
  const url = URL.canParse(value) ? new URL(value) : undefined;
  const ok =
    url !== undefined &&
    url.protocol === 'https:' &&
    url.username === '' &&
    url.password === '' &&
    url.search === '' &&
    url.hash === '' &&
    url.pathname.endsWith('/');
  if (!ok) {
    throw new Error(
      `RELAY_SITE_CONSOLE_URL must be an https URL ending in /, with no query or fragment, got "${value}"`,
    );
  }
  return url.href;
}

const escape = (v: string): string => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;');

/**
 * The hero's "See it live" and the header's Sign in and Sign up, each marker replaced by its
 * links or removed when there is no console. All three open the console's own pages.
 */
export function withTryLink(html: string, target: string | null): string {
  if (!html.includes(MARKER)) throw new Error('index.html has no try-link marker');
  return withAccountLinks(
    // A callback, so a `$&` or `$'` in the configured URL stays literal text.
    html.replace(MARKER, () =>
      target === null ? '' : `<a class="btn-link" href="${escape(target)}">See it live</a>`,
    ),
    target,
  );
}

/** The header's Sign in and Sign up, on every page since the header is shared (D-3150). */
export function withAccountLinks(html: string, target: string | null): string {
  if (!html.includes(ACCOUNT_MARKER)) throw new Error('the page has no account-links marker');
  return html.replace(ACCOUNT_MARKER, () =>
    target === null
      ? ''
      : `<a class="nav-btn" href="${escape(target)}">Sign in</a>\n          <a class="nav-btn primary" href="${escape(target)}#/signup">Sign up</a>`,
  );
}

export function tryLink(target: string | null): Plugin {
  return {
    name: 'relay-site-try-link',
    // The hero's link is the landing page's alone; every page's header has the account links.
    transformIndexHtml: {
      order: 'pre',
      handler: (html, ctx) =>
        ctx.path === '/index.html' ? withTryLink(html, target) : withAccountLinks(html, target),
    },
  };
}
