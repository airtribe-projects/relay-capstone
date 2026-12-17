import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../..', import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : [join(dir, e.name)],
  );
}

describe('docs links', () => {
  it('REQ-797: console and CLI docs links point at the wiki, never at README.md', () => {
    const sources = ['apps/console/src', 'apps/cli/src'].flatMap((d) => files(join(root, d)));
    // Never empty, or this would pass by pointing at the wrong folder.
    expect(sources.length).toBeGreaterThan(50);
    const hits = sources.flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line, i) =>
          /README\.md|#readme\b/i.test(line)
            ? [`${relative(root, file).replaceAll('\\', '/')}:${String(i + 1)}`]
            : [],
        ),
    );
    expect(hits).toEqual([]);
  });
});
