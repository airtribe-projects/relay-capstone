import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { claimProblems } from '../../../console/src/copy/copy.js';
import { parseClaimsData } from '../../src/proof/claims.js';

const read = (path: string): string =>
  readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const html = read('../../index.html');
const data = parseClaimsData(
  JSON.parse(read('../../src/claims.json')),
  JSON.parse(read('../../src/measured.json')),
);

/** The page's readable text: tags dropped, entities left, whitespace folded. */
function text(fragment: string): string {
  return fragment
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** A feature cell's body, found by its heading. */
function cell(heading: string): string {
  return (
    [...html.matchAll(/<li class="feature">([\s\S]*?)<\/li>/g)]
      .map((m) => m[1] ?? '')
      .find((c) => c.includes(`<h3>${heading}</h3>`)) ?? ''
  );
}

describe('proof points (REQ-393)', () => {
  it('REQ-393: the five parts of the promise sit on the feature cells that state them, each with its claim id (D-3162)', () => {
    const where: [string, string[]][] = [
      ['Recovers on its own', ['finishes', 'once']],
      ['Approvals where people are', ['decide']],
      ['AI that stays in bounds', ['ai-bounds']],
      ['See every step', ['show-how']],
    ];
    for (const [heading, claims] of where) {
      const body = cell(heading);
      expect(
        [...body.matchAll(/data-claim="([^"]+)"/g)].flatMap((m) => (m[1] ?? '').split(/\s+/)),
        heading,
      ).toEqual(claims);
      // The id ties the sentence to its entry in claims.json, which names the proof behind it.
      for (const id of claims) {
        expect(data.claims.find((c) => c.id === id)?.proofs.length ?? 0, id).toBeGreaterThan(0);
      }
      // No visible Proof link: the proof lives in docs/proof.md, linked from the README.
      expect(body, heading).not.toMatch(/proof\.html|>Proof</);
    }
    expect(html).not.toContain('class="proof-item"');
  });

  it('REQ-393: each cell says its product fact in the words the claim uses', () => {
    const recovers = text(cell('Recovers on its own'));
    expect(recovers).toContain('picks the run up at the step it reached and retries what failed');
    expect(recovers).toContain('{run_id}:{step_seq}');
    expect(recovers).toMatch(/a service that honours the key acts on it at most once/i);
    expect(text(cell('Approvals where people are'))).toContain(
      'the decision is recorded with who, when and what they saw',
    );
    expect(text(cell('AI that stays in bounds'))).toContain(
      'can only pick the options you declared',
    );
    expect(text(cell('See every step'))).toContain('a step trace you can read back');
  });

  it('REQ-393: every sentence on the page passes the brand claims check', () => {
    const body = /<body>([\s\S]*)<\/body>/.exec(html)?.[1] ?? '';
    const labels = [...html.matchAll(/(?:aria-label|alt|content|title)="([^"]+)"/g)].map(
      (m) => m[1] ?? '',
    );
    const problems = [text(body), ...labels].flatMap((t) =>
      t
        .split(/(?<=[.:])\s+/)
        .flatMap((sentence) => claimProblems(sentence).map((why) => `"${sentence}": ${why}`)),
    );
    expect(problems).toEqual([]);
    expect(text(body)).not.toMatch(/exactly[- ]once/i);
    // "Once" only as what a service that honours the key does, never as "sent once".
    expect(text(body) + labels.join(' ')).not.toMatch(/sent once/i);
  });

  it('REQ-393: says where the screens come from, and shows nothing the product lacks', () => {
    expect(text(html)).toContain(
      'Screens from the console, running the seeded support ticket triage workflow.',
    );
    expect(html).not.toMatch(/download (the )?trace/i);
    expect(html).not.toMatch(/keeps its full trace/i);
  });
});
