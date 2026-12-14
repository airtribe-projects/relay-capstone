import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { README_PAGES } from '../../../../scripts/wiki-build.mjs';

const repoDir = fileURLToPath(new URL('../../../../', import.meta.url));
const html = readFileSync(join(repoDir, 'apps/site/index.html'), 'utf8');
const css = readFileSync(join(repoDir, 'apps/site/src/site.css'), 'utf8');
const REPO = 'https://github.com/geopjinfo/relay';
const section = /<section class="trust"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';

const text = (t: string): string =>
  t
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

function cells(): { id: string; title: string; body: string }[] {
  return [...section.matchAll(/<li class="security-cell" id="([^"]+)"[^>]*>([\s\S]*?)<\/li>/g)].map(
    (m) => ({
      id: m[1] ?? '',
      title: text(/<h3>([\s\S]*?)<\/h3>/.exec(m[2] ?? '')?.[1] ?? ''),
      body: m[2] ?? '',
    }),
  );
}

/** GitHub's heading anchor: lower case, punctuation dropped, spaces to dashes. */
function slug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\w\- ]/g, '')
    .replace(/ /g, '-');
}

/**
 * The repo file and anchor a link points at, checked against the file as it is now. A wiki page is
 * built from the README section of the same name (scripts/wiki-build.mjs), so it checks that one.
 */
function target(href: string): { file: string; anchor: string } {
  const wiki = /^https:\/\/github\.com\/geopjinfo\/relay\/wiki\/([\w-]+)$/.exec(href);
  if (wiki !== null) {
    const page = wiki[1] ?? '';
    // The page must be one the wiki build makes, and its first README section is its own.
    const own = Object.entries(README_PAGES).find(([name]) => name === page)?.[1][0];
    if (own === undefined) throw new Error(`no wiki page ${page}`);
    return { file: 'README.md', anchor: slug(own) };
  }
  const m = /^https:\/\/github\.com\/geopjinfo\/relay(?:\/blob\/main\/([^#]+))?#?(.*)$/.exec(href);
  if (m === null) throw new Error(`not a repo link: ${href}`);
  return { file: m[1] ?? 'README.md', anchor: m[2] ?? '' };
}

describe('security strip (REQ-397)', () => {
  it('REQ-397: a strip of six cells names the audit log, roles, secrets, the SSRF guard, self-hosting and Postgres', () => {
    expect(cells().map((c) => [c.id, c.title])).toEqual([
      ['trust-audit', 'Audit log'],
      ['trust-roles', 'Roles'],
      ['trust-secrets', 'Secrets'],
      ['trust-ssrf', 'SSRF guard'],
      ['trust-self-hosted', 'Self-hosted'],
      ['trust-postgres', 'Your Postgres'],
    ]);
  });

  it('REQ-397: each cell links to the doc that proves it, and the anchor exists', () => {
    for (const cell of cells()) {
      // The link is the cell's action: a compact button in a row under the text (D-3154).
      const links = [
        ...cell.body.matchAll(
          /<p class="cell-actions">\s*<a\s+class="btn-link small"\s+href="([^"]+)"/g,
        ),
      ].map((m) => m[1] ?? '');
      expect(links, cell.id).toHaveLength(1);
      // And it is the cell's only link: the text itself links nothing.
      expect(cell.body.match(/<a\b/g), cell.id).toHaveLength(1);
      const { file, anchor } = target(links[0] ?? '');
      const path = join(repoDir, file);
      expect(existsSync(path), `${cell.id}: ${file}`).toBe(true);
      if (anchor !== '') {
        const headings = [...readFileSync(path, 'utf8').matchAll(/^#{1,6} (.+)$/gm)].map((h) =>
          slug(h[1] ?? ''),
        );
        expect(headings, `${cell.id}: #${anchor}`).toContain(anchor);
      }
    }
    expect(section).toContain(`${REPO}/blob/main/docs/architecture/threat-model.md`);
    // The repository was renamed; no link points at the old name.
    expect(section).not.toContain('relay-capstone');
  });

  it('REQ-397: says which protections need the production profile', () => {
    expect(text(section)).toMatch(/part of the production profile/);
    expect(section).not.toMatch(/never (be )?hacked|unbreakable|bank-grade|military-grade/i);
    const flat = text(section);
    // The webhook shared secret lives in the definition, so only the store's values are sealed.
    expect(flat).toMatch(/Values in the secrets store are never kept in plain text/);
    expect(flat).not.toMatch(/Every action is written/);
  });

  it('REQ-397: the cells run three across from tablet width and stack on a phone', () => {
    expect(css).toMatch(
      /@media \(min-width: 48rem\) \{\s*\.security-strip \{\s*grid-template-columns: repeat\(3, 1fr\);/,
    );
  });
});
