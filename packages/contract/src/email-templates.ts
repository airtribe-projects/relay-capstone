/**
 * Filling the email template files (D-3080), `NAME.html` and `NAME.txt` in
 * packages/clients/email-templates/, with `{{key}}` placeholders and no logic. Pure, so the
 * api's lib and the worker's services can use it; the composition roots load the files with
 * `loadEmailTemplates` from @relay/clients.
 */
export interface EmailTemplateSet {
  /** File name (`invite.html`) to its text, for every template file. */
  readonly files: Readonly<Record<string, string>>;
  /** The `brand.*` values except `brand.name`, from the console's tokens, fonts and mark. */
  readonly brand: Readonly<Record<string, string>>;
}

export interface RenderedTemplate {
  readonly html: string;
  readonly text: string;
}

const ENTITIES: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};
const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ENTITIES[c] ?? c);

const PLACEHOLDER = /\{\{\s*([a-z0-9_.]+)\s*\}\}/g;

/** Every placeholder key a template text names, in order of first use. */
export function placeholdersOf(template: string): string[] {
  return [...new Set([...template.matchAll(PLACEHOLDER)].map((m) => m[1] ?? ''))];
}

function fill(template: string, values: Readonly<Record<string, string>>, html: boolean): string {
  return template.replace(PLACEHOLDER, (_, key: string) => {
    const value = values[key];
    if (value === undefined) throw new Error(`email template placeholder {{${key}}} has no value`);
    // A link is built by code from the configured console URL; anything else is a bug.
    if (key.endsWith('_url') && !/^https?:\/\//.test(value))
      throw new Error(`email template link {{${key}}} is not http or https`);
    return html ? escapeHtml(value) : value;
  });
}

function file(set: EmailTemplateSet, name: string): string {
  const text = set.files[name];
  if (text === undefined) throw new Error(`email template ${name} not found`);
  return text;
}

/**
 * `NAME.html` and `NAME.txt` filled with the brand, the product name as `brand.name` and the
 * email's own values, which must be exactly the non-brand placeholders the two files name.
 */
export function renderEmailTemplate(
  set: EmailTemplateSet,
  name: string,
  values: Readonly<Record<string, string>>,
  product: string,
): RenderedTemplate {
  const html = file(set, `${name}.html`);
  // The editor's final newline is not part of the email.
  const text = file(set, `${name}.txt`).replace(/\r?\n$/, '');
  const named = new Set([...placeholdersOf(html), ...placeholdersOf(text)]);
  for (const key of Object.keys(values))
    if (key.startsWith('brand.') || !named.has(key))
      throw new Error(`email template ${name} has no placeholder {{${key}}}`);
  const all = { ...set.brand, 'brand.name': product, ...values };
  return { html: fill(html, all, true), text: fill(text, all, false) };
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** An ISO time as `Dec 16, 2026, 10:00 UTC`, the same in every email and with no locale. */
export function readableUtc(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new Error('email time is not a time');
  const month = MONTHS[d.getUTCMonth()];
  if (month === undefined) throw new Error('email time month out of range');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${month} ${String(d.getUTCDate())}, ${String(d.getUTCFullYear())}, ${hh}:${mm} UTC`;
}
