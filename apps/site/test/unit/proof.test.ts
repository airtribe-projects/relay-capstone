import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { claimProblems } from '../../../console/src/copy/copy.js';

const html = readFileSync(fileURLToPath(new URL('../../index.html', import.meta.url)), 'utf8');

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
  it('REQ-393: the five parts of the promise sit on the feature cells that state them, each with its Proof link (D-3046)', () => {
    const where: [string, string[]][] = [
      ['Recovers on its own', ['finishes', 'once']],
      ['Approvals where people are', ['decide']],
      ['AI that stays in bounds', ['ai-bounds']],
      ['See every step', ['show-how']],
    ];
    for (const [heading, claims] of where) {
      const body = cell(heading);
      expect(
        [...body.matchAll(/data-claim="([^"]+)"/g)].map((m) => m[1]),
        heading,
      ).toEqual(claims);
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
