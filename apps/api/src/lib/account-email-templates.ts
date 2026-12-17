import {
  ACCOUNT_EXPORT_ID_PATTERN,
  readableUtc,
  renderEmailTemplate,
  type EmailTemplateSet,
} from '@relay/contract';

/**
 * Verify, reset and invite emails (REQ-728 part two, D-2058). The text and HTML come from the
 * email template files with the console's brand (D-3080), which escape every value in the
 * HTML; nothing a person typed reaches the subject except an org name, flattened to one line.
 */
export type AccountEmail =
  | {
      readonly template: 'verify_email';
      readonly token: string;
      readonly displayName: string | null;
    }
  | { readonly template: 'reset_password'; readonly token: string }
  | {
      readonly template: 'invite';
      readonly token: string;
      readonly orgName: string;
      /** The inviter's display name, never their email (contract `OrgInvite.invited_by`). */
      readonly invitedBy: string;
      readonly role: string;
    }
  | {
      /** An export of the person's data is ready (REQ-726 part three); the link needs a session. */
      readonly template: 'data_export';
      readonly exportId: string;
      readonly expiresAt: Date;
      /** The stored file's size in bytes, as the export function measured it. */
      readonly bytes: number;
    };

export interface RenderedEmail {
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

export interface RenderOptions {
  /** RELAY_PUBLIC_URL, without a trailing slash. */
  readonly publicUrl: string;
  /** The product name in the subject and greeting, such as "Relay". */
  readonly product: string;
  /** The email templates and the brand, loaded once by the composition root (D-3080). */
  readonly templates: EmailTemplateSet;
  /** The clock the stated expiry counts from; the token is minted just before. */
  readonly now?: () => Date;
}

/**
 * How long each link works, as the emails state it. The token service mints with its own
 * ACCOUNT_TOKEN_TTL_SECONDS, which lib can't import; a test keeps the two equal (D-3075).
 */
export const ACCOUNT_LINK_LIFETIME_SECONDS = {
  verify_email: 24 * 3_600,
  reset_password: 3_600,
  invite: 7 * 86_400,
} as const;

/** "1 hour", "24 hours", "7 days": a whole number of days from two days up, else hours. */
function lifetime(seconds: number): string {
  const hours = seconds / 3_600;
  if (hours >= 48 && hours % 24 === 0) return `${String(hours / 24)} days`;
  return hours === 1 ? '1 hour' : `${String(hours)} hours`;
}

/** The lifetime and the expiry as a date, counted from the send, to the minute. */
function expiry(opts: RenderOptions, purpose: keyof typeof ACCOUNT_LINK_LIFETIME_SECONDS) {
  const seconds = ACCOUNT_LINK_LIFETIME_SECONDS[purpose];
  const at = (opts.now?.() ?? new Date()).getTime() + seconds * 1_000;
  return { expires_in: lifetime(seconds), expires_at: readableUtc(new Date(at).toISOString()) };
}

/**
 * The sections of an account export, in the order `relay_create_account_export` builds them
 * (migration 0200, format version 1); a test checks the two lists match (D-3079).
 */
export const ACCOUNT_EXPORT_SECTIONS = [
  { key: 'account', label: 'your profile' },
  { key: 'identities', label: 'linked sign-in identities' },
  { key: 'terms_acceptances', label: 'terms acceptances' },
  { key: 'orgs', label: 'organization memberships' },
  { key: 'workspaces', label: 'workspace memberships' },
  { key: 'api_keys', label: 'API keys (names and prefixes, never the keys)' },
  { key: 'sessions', label: 'sign-in sessions' },
  { key: 'approval_decisions', label: 'approval decisions (the latest 5,000)' },
] as const;

/** "512 bytes", "47.1 KB", "5.0 MB": binary units, one decimal from a kilobyte up. */
export function readableBytes(bytes: number): string {
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error('export size is not a size');
  if (bytes < 1_024) return bytes === 1 ? '1 byte' : `${String(bytes)} bytes`;
  // Pick the unit after rounding, so 1,048,575 bytes reads as 1.0 MB, not 1024.0 KB.
  const kb = (bytes / 1_024).toFixed(1);
  if (Number(kb) < 1_024) return `${kb} KB`;
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

// One line, no control characters, so a name can't add a header or fake a second paragraph.
// eslint-disable-next-line no-control-regex -- control characters are what this removes
const CONTROLS = /[\u0000-\u001f\u007f\u2028\u2029]+/g;
const line = (s: string, max: number): string => s.replace(CONTROLS, ' ').trim().slice(0, max);
// A token is base64url plus an optional `rly_inv_`; anything else never makes it into a link.
const TOKEN = /^(?:rly_inv_)?[A-Za-z0-9_-]{43}$/;

// The loopback hosts RELAY_PUBLIC_URL may use over http, as configuration allows them.
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

function consoleUrl(opts: RenderOptions, route: string): string {
  const base = new URL(opts.publicUrl);
  if (base.protocol !== 'https:' && !LOOPBACK_HOSTS.has(base.hostname))
    throw new Error('account email links need an https RELAY_PUBLIC_URL');
  return `${opts.publicUrl.replace(/\/+$/, '')}/console/#/${route}`;
}

function link(opts: RenderOptions, path: string, token: string): string {
  if (!TOKEN.test(token)) throw new Error('account email token is not a minted token');
  return consoleUrl(opts, path.replace('{token}', token));
}

export function renderAccountEmail(email: AccountEmail, opts: RenderOptions): RenderedEmail {
  const product = line(opts.product, 60);
  const render = (name: string, values: Record<string, string>) =>
    renderEmailTemplate(opts.templates, name, values, product);
  switch (email.template) {
    case 'verify_email': {
      const url = link(opts, 'verify?token={token}', email.token);
      const name = email.displayName === null ? '' : line(email.displayName, 120);
      return {
        subject: `Confirm your email for ${product}`,
        ...render('verify-email', {
          greeting: name === '' ? 'Hi,' : `Hi ${name},`,
          action_url: url,
          ...expiry(opts, 'verify_email'),
        }),
      };
    }
    case 'reset_password': {
      const url = link(opts, 'reset?token={token}', email.token);
      return {
        subject: `Reset your ${product} password`,
        ...render('reset-password', { action_url: url, ...expiry(opts, 'reset_password') }),
      };
    }
    case 'invite': {
      const url = link(opts, 'invite/{token}', email.token);
      const org = line(email.orgName, 80);
      return {
        subject: `You're invited to ${org} on ${product}`,
        ...render('invite', {
          invited_by: line(email.invitedBy, 120),
          org_name: org,
          role: line(email.role, 40),
          action_url: url,
          ...expiry(opts, 'invite'),
        }),
      };
    }
    case 'data_export': {
      if (!ACCOUNT_EXPORT_ID_PATTERN.test(email.exportId))
        throw new Error('account email export id is not a minted id');
      const url = consoleUrl(opts, `settings/account?export=${email.exportId}`);
      return {
        subject: `Your ${product} data export is ready`,
        ...render('data-export', {
          expires_at: readableUtc(email.expiresAt.toISOString()),
          size: readableBytes(email.bytes),
          contents: ACCOUNT_EXPORT_SECTIONS.map((s) => s.label).join(', '),
          action_url: url,
        }),
      };
    }
  }
}
