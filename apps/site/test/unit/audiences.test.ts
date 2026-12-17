import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const html = read('../../index.html');
const css = read('../../src/site.css');
const section = /<section class="audiences"[\s\S]*?<\/section>/.exec(html)?.[0] ?? '';

const clean = (t: string): string =>
  t
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

function side(id: string): { heading: string; points: string[] } {
  const body = new RegExp(`<div class="side" id="${id}">([\\s\\S]*?)</ul>`).exec(section)?.[1];
  return {
    heading: clean(/<h3>([\s\S]*?)<\/h3>/.exec(body ?? '')?.[1] ?? ''),
    points: [...(body ?? '').matchAll(/<li>([\s\S]*?)<\/li>/g)].map((m) => clean(m[1] ?? '')),
  };
}

describe('built for both sides (REQ-396)', () => {
  it('REQ-396: the section is "Built for both sides", ops first and developers second', () => {
    expect(clean(/<h2 id="audiences-title">([\s\S]*?)<\/h2>/.exec(section)?.[1] ?? '')).toBe(
      'Built for both sides',
    );
    const ids = [...section.matchAll(/<div class="side" id="([^"]+)">/g)].map((m) => m[1]);
    expect(ids).toEqual(['for-ops', 'for-developers']);
  });

  it('REQ-396: ops teams get the Simple view, approvals and plain language', () => {
    const ops = side('for-ops');
    expect(ops.heading).toBe('For ops teams');
    expect(ops.points.join(' ')).toMatch(/Simple view/);
    expect(ops.points.join(' ')).toMatch(/Approve or reject/);
    expect(ops.points.join(' ')).toMatch(/Waiting for approval/);
    // No developer terms leak into the ops side.
    expect(ops.points.join(' ')).not.toMatch(/\b(API|CLI|HMAC|OpenTelemetry|idempoten)/);
  });

  it('REQ-396: developers get the API, CLI, signed webhooks, OpenTelemetry and Postgres only', () => {
    const dev = side('for-developers');
    expect(dev.heading).toBe('For developers');
    const all = dev.points.join(' ');
    for (const term of ['API', 'CLI', 'HMAC-SHA256', 'OpenTelemetry', 'Postgres is the only']) {
      expect(all).toContain(term);
    }
    // Signing and the typed client exist only under the production profile, and say so.
    for (const point of dev.points.filter((p) => /HMAC|typed TypeScript client/.test(p))) {
      expect(point).toMatch(/production profile/);
    }
  });

  it('REQ-396: the two sides sit side by side from tablet width and stack on a phone', () => {
    expect(css).toMatch(
      /@media \(min-width: 48rem\) \{\s*\.audience-grid \{\s*grid-template-columns: 1fr 1fr;/,
    );
  });
});
