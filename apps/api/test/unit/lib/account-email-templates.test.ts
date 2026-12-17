import { readFileSync } from 'node:fs';
import { loadEmailTemplates } from '@relay/clients';
import { describe, expect, it } from 'vitest';
import {
  ACCOUNT_EXPORT_SECTIONS,
  ACCOUNT_LINK_LIFETIME_SECONDS,
  readableBytes,
  renderAccountEmail,
} from '../../../src/lib/account-email-templates.js';
import { ACCOUNT_TOKEN_TTL_SECONDS } from '../../../src/services/account-token-service.js';

const TOKEN = 'A'.repeat(43);
const templates = loadEmailTemplates(new URL('../../../../../', import.meta.url));
const NOW = new Date('2026-12-13T09:30:00Z');
const opts = { publicUrl: 'https://relay.example', product: 'Relay', templates, now: () => NOW };

describe('account email templates', () => {
  it('REQ-728: verify, reset and invite each link to their console page with the token', () => {
    const verify = renderAccountEmail(
      { template: 'verify_email', token: TOKEN, displayName: 'Ann' },
      opts,
    );
    expect(verify.subject).toBe('Confirm your email for Relay');
    expect(verify.text).toContain(`https://relay.example/console/#/verify?token=${TOKEN}`);
    expect(verify.text).toContain('Hi Ann,');
    expect(verify.text).toContain('24 hours');
    const reset = renderAccountEmail({ template: 'reset_password', token: TOKEN }, opts);
    expect(reset.text).toContain(`https://relay.example/console/#/reset?token=${TOKEN}`);
    expect(reset.text).toContain('1 hour');
    expect(reset.text).toContain('API keys keep working');
    const invite = renderAccountEmail(
      {
        template: 'invite',
        token: `rly_inv_${TOKEN}`,
        orgName: 'Acme',
        invitedBy: 'Bo',
        role: 'member',
      },
      opts,
    );
    expect(invite.subject).toBe("You're invited to Acme on Relay");
    expect(invite.text).toContain(`https://relay.example/console/#/invite/rly_inv_${TOKEN}`);
    expect(invite.html).toContain(`href="https://relay.example/console/#/invite/rly_inv_${TOKEN}"`);
  });

  it('REQ-728: names are escaped in html and flattened to one line in the subject and text', () => {
    const invite = renderAccountEmail(
      {
        template: 'invite',
        token: TOKEN,
        orgName: 'Evil\r\nBcc: x@y.z <script>',
        invitedBy: '<img src=x onerror=alert(1)>',
        role: 'admin',
      },
      opts,
    );
    expect(invite.subject).not.toMatch(/[\r\n]/);
    expect(invite.subject).toBe("You're invited to Evil Bcc: x@y.z <script> on Relay");
    expect(invite.html).not.toContain('<script>');
    // The layout carries one image, the mark, as a data URI; an injected tag would add a second.
    const imgs = invite.html.match(/<img\b[^>]*>/gi) ?? [];
    expect(imgs).toHaveLength(1);
    expect(imgs[0]).toMatch(/\ssrc="data:/);
    expect(invite.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(invite.text.split('\n\n')[0]).not.toMatch(/\r|\n/);
  });

  it('REQ-728: only a minted token and an https public URL make a link', () => {
    expect(() =>
      renderAccountEmail({ template: 'reset_password', token: 'x"><a href=evil' }, opts),
    ).toThrow(/minted token/);
    expect(() =>
      renderAccountEmail(
        { template: 'reset_password', token: TOKEN },
        { publicUrl: 'http://relay.example', product: 'Relay', templates },
      ),
    ).toThrow(/https/);
    expect(
      renderAccountEmail(
        { template: 'reset_password', token: TOKEN },
        { publicUrl: 'http://localhost:3000/', product: 'Relay', templates },
      ).text,
    ).toContain(`http://localhost:3000/console/#/reset?token=${TOKEN}`);
  });

  it('REQ-728: an http public URL on the IPv6 loopback, which configuration accepts, makes a link', () => {
    expect(
      renderAccountEmail(
        { template: 'reset_password', token: TOKEN },
        { publicUrl: 'http://[::1]:8080', product: 'Relay', templates },
      ).text,
    ).toContain(`http://[::1]:8080/console/#/reset?token=${TOKEN}`);
  });

  it('REQ-728: every email says what to do if it was not expected', () => {
    for (const e of [
      { template: 'verify_email', token: TOKEN, displayName: null },
      { template: 'reset_password', token: TOKEN },
      { template: 'invite', token: TOKEN, orgName: 'A', invitedBy: 'B', role: 'viewer' },
    ] as const) {
      const r = renderAccountEmail(e, opts);
      expect(r.text).toMatch(/ignore/i);
      expect(r.html).toMatch(/^<!doctype html>/);
    }
  });

  it('REQ-726: the data export notice links to the account page by export id and names the last day', () => {
    const id = 'exp_0f8fad5b-d9cb-469f-a165-70867728950e';
    const mail = renderAccountEmail(
      {
        template: 'data_export',
        exportId: id,
        expiresAt: new Date('2026-12-17T10:00:00Z'),
        bytes: 48_213,
      },
      opts,
    );
    expect(mail.subject).toBe('Your Relay data export is ready');
    expect(mail.text).toContain(`https://relay.example/console/#/settings/account?export=${id}`);
    expect(mail.text).toContain('until Dec 17, 2026, 10:00 UTC, then it is deleted');
    expect(mail.html).toContain('Download export');
    expect(() =>
      renderAccountEmail(
        { template: 'data_export', exportId: 'exp_../../x', expiresAt: new Date(), bytes: 1 },
        opts,
      ),
    ).toThrow(/not a minted id/);
  });

  it('REQ-728: the data export notice states its size and every section the file holds', () => {
    const id = 'exp_0f8fad5b-d9cb-469f-a165-70867728950e';
    const mail = renderAccountEmail(
      { template: 'data_export', exportId: id, expiresAt: NOW, bytes: 48_213 },
      opts,
    );
    expect(mail.text).toContain('The file is 47.1 KB');
    for (const section of ACCOUNT_EXPORT_SECTIONS) {
      expect(mail.text).toContain(section.label);
      expect(mail.html).toContain(section.label);
    }
    expect(() =>
      renderAccountEmail(
        { template: 'data_export', exportId: id, expiresAt: NOW, bytes: -1 },
        opts,
      ),
    ).toThrow(/size/);
  });

  it('REQ-728: export sizes read in bytes, KB and MB', () => {
    expect(readableBytes(0)).toBe('0 bytes');
    expect(readableBytes(1)).toBe('1 byte');
    expect(readableBytes(1_023)).toBe('1023 bytes');
    expect(readableBytes(1_024)).toBe('1.0 KB');
    expect(readableBytes(5 * 1_048_576 + 1)).toBe('5.0 MB');
    expect(readableBytes(1_048_575)).toBe('1.0 MB');
    expect(() => readableBytes(1.5)).toThrow(/size/);
  });

  it('REQ-728: the listed export sections are exactly the ones the export function builds', () => {
    const sql = readFileSync(
      new URL('../../../../../packages/db/migrations/0200_account_exports.sql', import.meta.url),
      'utf8',
    );
    // The top-level keys of the document, minus the envelope and the truncation flag.
    const built = [...sql.matchAll(/^ {8}'([a-z_]+)', /gm)]
      .map((m) => m[1])
      .filter(
        (k) =>
          !['format', 'version', 'generated_at', 'approval_decisions_truncated'].includes(k ?? ''),
      );
    expect(ACCOUNT_EXPORT_SECTIONS.map((s) => s.key)).toEqual(built);
  });

  it('REQ-728: all four account emails use the branded layout with a text part, links on the configured console URL and no remote images', () => {
    const id = 'exp_0f8fad5b-d9cb-469f-a165-70867728950e';
    const all = [
      { template: 'verify_email', token: TOKEN, displayName: 'Ann' },
      { template: 'reset_password', token: TOKEN },
      { template: 'invite', token: TOKEN, orgName: 'Acme', invitedBy: 'Bo', role: 'member' },
      {
        template: 'data_export',
        exportId: id,
        expiresAt: new Date('2026-12-17T10:00:00Z'),
        bytes: 48_213,
      },
    ] as const;
    for (const e of all) {
      const r = renderAccountEmail(e, opts);
      // The html as a browser reads it: runs of whitespace are one space.
      const flat = r.html.replace(/\s+/g, ' ');
      expect(r.text.length).toBeGreaterThan(0);
      expect(flat).toContain('max-width: 600px');
      expect(r.html).toContain('src="data:image/svg+xml;base64,');
      expect(flat).toMatch(/<div style="display: none[^>]*>[^<]+<\/div>/);
      expect(flat).toMatch(/You got this email because/);
      expect(r.html).not.toMatch(/\{\{|<link|<script|url\(/i);
      // Exactly one image, the mark, and every image source is a data URI (no fetched image).
      const imgs = r.html.match(/<img\b[^>]*>/gi) ?? [];
      expect(imgs).toHaveLength(1);
      for (const img of imgs) expect(img).toMatch(/\ssrc="data:/);
      const hrefs = [...r.html.matchAll(/href="([^"]+)"/g)].map((m) => m[1] ?? '');
      expect(hrefs.length).toBeGreaterThan(0);
      for (const h of hrefs) expect(h.startsWith('https://relay.example/console/#/')).toBe(true);
      // The wording of the text part is the html's, line for line; a bare link is the button's.
      for (const l of r.text.split('\n').filter((x) => x !== '' && !/^https?:\/\/\S+$/.test(x)))
        expect(flat).toContain(l);
    }
  });

  it('REQ-728: a hostile org name or inviter is text in the html, never markup, and the subject is unchanged', () => {
    const r = renderAccountEmail(
      {
        template: 'invite',
        token: TOKEN,
        orgName: '"><svg onload=alert(1)>',
        invitedBy: "</td></tr></table><a href='javascript:x'>",
        role: 'member',
      },
      opts,
    );
    expect(r.subject).toBe(`You're invited to "><svg onload=alert(1)> on Relay`);
    expect(r.html).not.toContain('<svg onload');
    expect(r.html).not.toMatch(/href=.javascript/);
    expect(r.html).toContain('&quot;&gt;&lt;svg onload=alert(1)&gt;');
    expect(r.html).toContain('&lt;/td&gt;&lt;/tr&gt;&lt;/table&gt;');
  });

  it('REQ-728: verify, reset and invite end with the security line, the lifetime of their token and its expiry as a date', () => {
    const cases = [
      [
        { template: 'verify_email', token: TOKEN, displayName: null },
        '24 hours',
        'Dec 14, 2026, 09:30 UTC',
      ],
      [{ template: 'reset_password', token: TOKEN }, '1 hour', 'Dec 13, 2026, 10:30 UTC'],
      [
        { template: 'invite', token: TOKEN, orgName: 'A', invitedBy: 'B', role: 'viewer' },
        '7 days',
        'Dec 20, 2026, 09:30 UTC',
      ],
    ] as const;
    for (const [e, lifetime, at] of cases) {
      const r = renderAccountEmail(e, opts);
      const security = `Didn't ask for this? Ignore it. The link expires in ${lifetime}, on ${at}.`;
      expect(r.text, e.template).toContain(security);
      expect(r.html.replace(/\s+/g, ' '), e.template).toContain(security);
    }
  });

  it('REQ-728: only the written-out link may wrap anywhere; the prose around it and the security line wrap at word breaks', () => {
    for (const e of [
      { template: 'verify_email', token: TOKEN, displayName: null },
      { template: 'reset_password', token: TOKEN },
      { template: 'invite', token: TOKEN, orgName: 'A', invitedBy: 'B', role: 'viewer' },
      {
        template: 'data_export',
        exportId: 'exp_0f8fad5b-d9cb-469f-a165-70867728950e',
        expiresAt: new Date('2026-12-17T10:00:00Z'),
        bytes: 48_213,
      },
    ] as const) {
      const r = renderAccountEmail(e, opts);
      const flat = r.html.replace(/\s+/g, ' ');
      expect(flat, e.template).not.toMatch(/word-break/);
      expect(flat, e.template).toMatch(
        /Or paste this link into your browser: <span style="overflow-wrap: ?anywhere">https:\/\/relay\.example\/console\/#\/[^<]+<\/span>/,
      );
      const security = /<p\b([^>]*)>\s*Didn't ask for/.exec(flat);
      expect(security?.[1], e.template).not.toMatch(/overflow-wrap|word-break/);
    }
  });

  it('REQ-728: the link lifetimes the emails state are the lifetimes the tokens are minted with', () => {
    expect(ACCOUNT_LINK_LIFETIME_SECONDS).toEqual(ACCOUNT_TOKEN_TTL_SECONDS);
  });

  it('REQ-728: an invite names who invited, the role, the organization and when it expires, and its footer names the organization', () => {
    const r = renderAccountEmail(
      { template: 'invite', token: TOKEN, orgName: 'Acme', invitedBy: 'Bo', role: 'admin' },
      opts,
    );
    for (const l of [
      'Invited by: Bo',
      'Role: admin',
      'Organization: Acme',
      'Expires: Dec 20, 2026, 09:30 UTC',
      'Sent by Relay for Acme.',
    ]) {
      expect(r.text).toContain(l);
      expect(r.html.replace(/\s+/g, ' ')).toContain(l);
    }
    expect(r.html).toMatch(/<h1\b[^>]*>\s*Join Acme on Relay\s*<\/h1>/);
  });
});
