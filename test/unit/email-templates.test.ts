import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadEmailTemplates } from '@relay/clients';
import { placeholdersOf, readableUtc, renderEmailTemplate } from '@relay/contract';

const ROOT = new URL('../../', import.meta.url);
const DIR = new URL('packages/clients/email-templates/', ROOT);
const SET = loadEmailTemplates(ROOT);
const read = (name: string) => readFileSync(new URL(name, DIR), 'utf8');
const NAMES = readdirSync(DIR)
  .filter((f) => f.endsWith('.html'))
  .map((f) => f.slice(0, -5));

// What the api and worker pass for each template; the renderer refuses any other set.
const VALUES: Readonly<Record<string, readonly string[]>> = {
  'verify-email': ['greeting', 'action_url', 'expires_in', 'expires_at'],
  'reset-password': ['action_url', 'expires_in', 'expires_at'],
  invite: ['invited_by', 'org_name', 'role', 'action_url', 'expires_in', 'expires_at'],
  'data-export': ['expires_at', 'contents', 'size', 'action_url'],
  notification: ['line'],
  'notification-run': [
    'line',
    'run_url',
    'workflow',
    'run_id',
    'step',
    'status',
    'at',
    'settings_url',
  ],
  'notification-run-failed': [
    'line',
    'run_url',
    'workflow',
    'run_id',
    'step',
    'status',
    'at',
    'started',
    'duration',
    'attempts',
    'settings_url',
  ],
  'notification-approval': [
    'line',
    'approve_url',
    'reject_url',
    'run_url',
    'to',
    'expires_at',
    'workflow',
    'run_id',
    'step',
    'at',
    'input',
    'settings_url',
  ],
};
const sample = (name: string) =>
  Object.fromEntries(
    (VALUES[name] ?? []).map((k) => [k, k.endsWith('_url') ? `https://relay.example/${k}` : k]),
  );

const NAMED_COLOURS =
  'black|white|red|green|blue|yellow|orange|purple|violet|pink|brown|gray|grey|silver|gold|navy|teal|maroon|olive|lime|aqua|cyan|magenta|fuchsia|indigo|beige|ivory|coral|salmon|crimson|tomato|khaki|plum|orchid|tan|chocolate|currentcolor';

describe('email templates (D-3080)', () => {
  it('REQ-728: every template pair names exactly the placeholders the code provides, plus brand ones', () => {
    expect([...NAMES].sort()).toEqual(Object.keys(VALUES).sort());
    for (const name of NAMES) {
      const keys = [
        ...placeholdersOf(read(`${name}.html`)),
        ...placeholdersOf(read(`${name}.txt`)),
      ];
      expect(new Set(keys.filter((k) => !k.startsWith('brand.'))), name).toEqual(
        new Set(VALUES[name]),
      );
      expect(() => renderEmailTemplate(SET, name, sample(name), 'Relay'), name).not.toThrow();
    }
  });

  it('REQ-728: no template hard-codes a colour or a font family', () => {
    const colour = new RegExp(
      `#[0-9a-f]{3,8}\\b|\\b(?:rgba?|hsla?|oklch|oklab|lab|lch|hwb|color)\\(|(?<![\\w-])(?:${NAMED_COLOURS})(?![\\w-])`,
      'i',
    );
    for (const name of NAMES) {
      const html = read(`${name}.html`);
      const styles = [
        ...[...html.matchAll(/style="([^"]*)"/g)].map((m) => m[1] ?? ''),
        ...[...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1] ?? ''),
      ];
      for (const css of styles) {
        expect(css, name).not.toMatch(colour);
        for (const font of css.matchAll(/font-family:\s*([^;]*)/g))
          expect(font[1], name).toMatch(/^\{\{brand\.font(_mono)?\}\}$/);
      }
      expect(html, name).not.toMatch(/<svg|<link|<script|url\(|src="(?!\{\{brand\.logo\}\})/i);
    }
  });

  it('REQ-728: every brand placeholder resolves from the console tokens, fonts and mark', () => {
    const brand: Readonly<Record<string, string | undefined>> = {
      ...SET.brand,
      'brand.name': 'Relay',
    };
    const used = new Set(NAMES.flatMap((n) => placeholdersOf(read(`${n}.html`))));
    for (const key of [...used].filter((k) => k.startsWith('brand.')))
      expect(brand[key], key).toBeTruthy();
    const tokens = readFileSync(new URL('apps/console/src/styles/tokens.css', ROOT), 'utf8');
    expect(tokens).toContain(`--primary: ${brand['brand.primary'] ?? ''};`);
    expect(tokens).toContain(`--fg: ${brand['brand.dark.text'] ?? ''};`);
    expect(brand['brand.text']).not.toBe(brand['brand.dark.text']);
    expect(brand['brand.font']).toMatch(/IBM Plex Sans/);
    expect(brand['brand.logo']).toMatch(/^data:image\/svg\+xml;base64,/);
    const readme = read('README.md');
    for (const key of Object.keys(brand)) expect(readme, key).toContain(key);
    for (const name of NAMES) expect(readme, name).toContain(`\`${name}\``);
  });

  it('REQ-728: brand and email values are escaped in the html and kept as is in the text', () => {
    const r = renderEmailTemplate(
      SET,
      'invite',
      { ...sample('invite'), org_name: '<i>x</i>' },
      '<b>Acme & "Co"</b>',
    );
    expect(r.html).toContain('&lt;b&gt;Acme &amp; &quot;Co&quot;&lt;/b&gt;');
    expect(r.html).toContain('&lt;i&gt;x&lt;/i&gt;');
    expect(r.html).not.toMatch(/<b>|<i>|\{\{/);
    expect(r.text).toContain('join <i>x</i> on <b>Acme & "Co"</b> as role.');
  });

  it('REQ-728: every email has a preheader, a heading, the link under each button and a Sent by footer', () => {
    for (const name of NAMES) {
      const r = renderEmailTemplate(SET, name, sample(name), 'Relay');
      const flat = r.html.replace(/\s+/g, ' ');
      expect(flat, name).toMatch(/<div style="display: none[^>]*> ?\S[^<]*<\/div>/);
      expect(flat, name).toMatch(/<h1\b[^>]*>[^<]*\S[^<]*<\/h1>/);
      expect(flat, name).toContain('Sent by Relay');
      expect(r.text, name).toContain('Sent by Relay');
      // A button's link is also written out in full, for a client that drops the button.
      for (const m of r.html.matchAll(/<a\s[^>]*href="([^"]+)"[^>]*>\s*[A-Z][a-z]/g))
        expect(flat.split(m[1] ?? '').length, `${name} ${m[1] ?? ''}`).toBeGreaterThan(2);
    }
  });

  it('REQ-728: an expiry reads as a date, the same in every email and with no locale', () => {
    expect(readableUtc('2026-12-16T10:05:00.000Z')).toBe('Dec 16, 2026, 10:05 UTC');
    expect(readableUtc('2026-01-02T00:00:59.999Z')).toBe('Jan 2, 2026, 00:00 UTC');
    expect(() => readableUtc('soon')).toThrow(/not a time/);
  });

  it('REQ-728: a missing value, an unused value, a non-http link or a missing template fails loudly', () => {
    const noLink = Object.fromEntries(
      Object.entries(sample('reset-password')).filter(([k]) => k !== 'action_url'),
    );
    expect(() => renderEmailTemplate(SET, 'reset-password', noLink, 'Relay')).toThrow(
      /\{\{action_url\}\} has no value/,
    );
    expect(() =>
      renderEmailTemplate(SET, 'reset-password', { ...sample('reset-password'), x: 'y' }, 'Relay'),
    ).toThrow(/no placeholder \{\{x\}\}/);
    expect(() =>
      renderEmailTemplate(
        SET,
        'reset-password',
        { ...sample('reset-password'), action_url: 'javascript:alert(1)' },
        'Relay',
      ),
    ).toThrow(/not http or https/);
    expect(() => renderEmailTemplate(SET, 'nope', {}, 'Relay')).toThrow(/nope\.html not found/);
  });
});
