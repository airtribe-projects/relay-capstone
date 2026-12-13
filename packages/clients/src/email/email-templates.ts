import { readdirSync, readFileSync } from 'node:fs';

/** The same shape as `EmailTemplateSet` in @relay/contract, which fills it. */
export interface LoadedEmailTemplates {
  /** File name (`invite.html`) to its text, for every template file. */
  readonly files: Readonly<Record<string, string>>;
  /** The `brand.*` values except `brand.name`. */
  readonly brand: Readonly<Record<string, string>>;
}

// One custom property's value from the first block a selector opens in a stylesheet.
function token(css: string, block: string, name: string): string {
  const start = css.indexOf(block);
  const end = start === -1 ? -1 : css.indexOf('}', start);
  const value = new RegExp(`(?:^|\\s)--${name}:\\s*([^;]+);`, 'm').exec(css.slice(start, end))?.[1];
  if (start === -1 || value === undefined) throw new Error(`brand token --${name} not found`);
  return value.trim();
}

// Brand placeholder name to the console role token it takes (REQ-240).
const COLOURS: Readonly<Record<string, string>> = {
  background: 'bg',
  surface: 'surface',
  border: 'border',
  border_strong: 'border-strong',
  text: 'fg',
  muted: 'fg-muted',
  primary: 'primary',
  on_primary: 'on-primary',
  accent: 'accent',
};
const DARK_BLOCK = ":root:not([data-theme='light'])";

/**
 * Reads every template file and the `brand.*` values (D-3080) from the console's single
 * sources: tokens.css (light and dark role colours), global.css (font stacks) and the
 * brand favicon (the mark, as a data URI image). `root` is the repository root; the api and
 * worker images keep the same layout. Read once at start, so an edit needs a restart; a missing
 * file or token throws.
 */
export function loadEmailTemplates(root: URL): LoadedEmailTemplates {
  const read = (path: string) => readFileSync(new URL(path, root), 'utf8');
  const dir = new URL('packages/clients/email-templates/', root);
  const files = Object.fromEntries(
    readdirSync(dir)
      .filter((f) => /\.(html|txt)$/.test(f))
      .map((f) => [f, readFileSync(new URL(f, dir), 'utf8')]),
  );
  const tokens = read('apps/console/src/styles/tokens.css');
  const global = read('apps/console/src/styles/global.css');
  const logo = Buffer.from(read('apps/console/src/brand/favicon.svg')).toString('base64');
  const brand: Record<string, string> = {
    'brand.logo': `data:image/svg+xml;base64,${logo}`,
    'brand.font': token(global, '@theme', 'font-sans'),
    'brand.font_mono': token(global, '@theme', 'font-mono'),
  };
  for (const [key, role] of Object.entries(COLOURS)) {
    brand[`brand.${key}`] = token(tokens, ':root {', role);
    brand[`brand.dark.${key}`] = token(tokens, DARK_BLOCK, role);
  }
  return { files, brand };
}
