import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const RUNBOOK = readFileSync(new URL('../../../docs/RUNBOOK.md', import.meta.url), 'utf8');

/** The numbered steps of the RUNBOOK bullet that starts with `title`. */
function steps(title: string): string[] {
  const bullet = RUNBOOK.split('\n').find((l) => l.startsWith(`- **${title}**`)) ?? '';
  return bullet.split(/ (?=\d\. )/).slice(1);
}

describe('KEK rotation procedure (REQ-223)', () => {
  it('REQ-223: every api and worker can open the new KEK before any wrap moves to it', () => {
    const s = steps('Rotate the KEK.');
    const stage = s.findIndex(
      (x) =>
        /new key added to `RELAY_SECRETS_KEK_PREVIOUS`/.test(x) && /every api and worker/.test(x),
    );
    const swap = s.findIndex((x) => /new key in `RELAY_SECRETS_KEK`/.test(x));
    const sweep = s.findIndex((x) => x.includes('secrets:rewrap'));
    expect(stage).toBeGreaterThanOrEqual(0);
    expect(swap).toBeGreaterThan(stage);
    expect(s[swap]).toMatch(/every api and worker/);
    expect(sweep).toBeGreaterThan(swap);
  });

  it("REQ-763: one org's new KEK reaches every api and worker before it becomes current", () => {
    const s = steps('Rotate one org.');
    const stage = s.findIndex((x) => /`previous`/.test(x) && /every api and worker/.test(x));
    const swap = s.findIndex((x) => /new one as `current`/.test(x));
    expect(stage).toBeGreaterThanOrEqual(0);
    expect(swap).toBeGreaterThan(stage);
    expect(s[swap]).toMatch(/every api and worker/);
  });
});
