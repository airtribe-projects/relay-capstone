import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// REQ-797: the console talks about the product, never about how the project is graded. The
// `graded` profile value and the showcase route and field names stay; what a person reads changes.
const src = fileURLToPath(new URL('../../src/', import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? sources(join(dir, e.name))
      : /\.tsx?$/.test(e.name)
        ? [join(dir, e.name)]
        : [],
  );
}

const WORDS = /\b(graded profile|showcases?|capstone|assignment|mock world|the pack)\b/i;

/** String literals and JSX text in a file, with comments dropped. */
function visibleText(code: string): string[] {
  const bare = code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const literals = [...bare.matchAll(/'([^'\n]*)'|"([^"\n]*)"|`([^`]*)`/g)].map(
    (m) => m[1] ?? m[2] ?? m[3] ?? '',
  );
  const jsx = [...bare.matchAll(/>([^<>{}]+)</g)].map((m) => m[1] ?? '');
  // Words a person reads have a space in them; paths, URLs, keys and code between tags don't count.
  return [...literals, ...jsx].filter(
    (t) => / /.test(t.trim()) && !/^(https?:|[#/])|=>|;|\?\?/.test(t.trim()),
  );
}

describe('console product voice (REQ-797)', () => {
  it('REQ-797: no console text says graded profile, showcase, capstone or mock world', () => {
    const hits = sources(src).flatMap((file) =>
      visibleText(readFileSync(file, 'utf8'))
        .filter((t) => WORDS.test(t))
        .map((t) => `${relative(src, file)}: ${t.trim()}`),
    );
    expect(hits).toEqual([]);
  });
});
