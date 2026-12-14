import { fileURLToPath } from 'node:url';
import { defineConfig, type UserConfig } from 'vite';
import { analytics, siteAnalytics } from './plugins/analytics.js';
import { seo, siteUrl } from './plugins/seo.js';
import { siteChrome } from './plugins/site-chrome.js';
import { templateShowcase } from './plugins/templates.js';
import { consoleUrl, tryLink } from './plugins/try-link.js';

// A static page: HTML and one stylesheet, no framework (REQ-390, D-580). Caddy serves dist/ at /.
export const siteConfig: UserConfig = {
  base: '/',
  // Absolute URLs for previews and search come from RELAY_SITE_URL at build time (REQ-400).
  // Sign in, Sign up and "See it live" link to a hosted console only when the build names one (REQ-486).
  // Off unless RELAY_SITE_ANALYTICS=on: the links then carry a same-origin ping (REQ-403).
  // The template cards are recorded into templates.html (D-1758); this ships their thumbnails.
  plugins: [
    siteChrome(),
    tryLink(consoleUrl()),
    templateShowcase(),
    seo(siteUrl()),
    analytics(siteAnalytics()),
  ],
  // Fonts and tokens come from the console's stylesheets, so the two never drift (D-580).
  server: { fs: { allow: ['..', '../../node_modules'] } },
  // No data: URIs: default-src 'self' blocks them, so every asset ships as its own file.
  // The landing page, the recorded runs and templates moved off it (D-3055) and the legal pages
  // (REQ-784). The proof lives in docs/proof.md, not on the site (D-3162).
  build: {
    assetsInlineLimit: 0,
    cssCodeSplit: false,
    rolldownOptions: {
      input: {
        index: fileURLToPath(new URL('index.html', import.meta.url)),
        demo: fileURLToPath(new URL('demo.html', import.meta.url)),
        templates: fileURLToPath(new URL('templates.html', import.meta.url)),
        terms: fileURLToPath(new URL('terms.html', import.meta.url)),
        privacy: fileURLToPath(new URL('privacy.html', import.meta.url)),
        'acceptable-use': fileURLToPath(new URL('acceptable-use.html', import.meta.url)),
      },
    },
  },
};

export default defineConfig(siteConfig);
