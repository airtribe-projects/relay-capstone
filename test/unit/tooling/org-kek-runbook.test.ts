import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repo = fileURLToPath(new URL('../../..', import.meta.url));
const read = (path: string): string => readFileSync(`${repo}/${path}`, 'utf8');

/** One RUNBOOK section, from its heading to the next of the same level. */
function section(doc: string, heading: string): string {
  const start = doc.indexOf(`\n### ${heading}\n`);
  expect(start, heading).toBeGreaterThanOrEqual(0);
  const end = doc.indexOf('\n## ', start + 1);
  return doc.slice(start, end === -1 ? undefined : end).replace(/\s+/g, ' ');
}

describe('per-org KEK backup erasure', () => {
  it('REQ-763: the runbook says backups taken before the org moved to its KEK still open under the install KEK', () => {
    const text = section(read('docs/RUNBOOK.md'), "Per-org KEKs and one org's rotation");
    expect(text).not.toContain(
      'every copy of its data keys, backups included, was wrapped under it',
    );
    expect(text).toContain(
      'A backup taken before then still holds keys wrapped under the install KEK',
    );
    const spec = read('specs/requirements.md').replace(/\s+/g, ' ');
    expect(spec).not.toContain('so dropping the KEK shreds the org in backups too');
  });
});
