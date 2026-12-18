import { lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';

/** Why a file inside the checkout was not written. */
export class ConfinedWriteError extends Error {}

/** A refusal from the filesystem itself (EACCES, EISDIR, ENOSPC...), as fs calls throw it. */
export const isFsError = (err: unknown): err is Error & { readonly code: string } =>
  err instanceof Error && 'code' in err && typeof err.code === 'string';

function kind(path: string): 'missing' | 'dir' | 'file' | 'other' {
  try {
    const stat = lstatSync(path);
    return stat.isDirectory() ? 'dir' : stat.isFile() ? 'file' : 'other';
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'ENOENT') return 'missing';
    throw err;
  }
}

/**
 * Writes `text` to `target`, which must sit under `root`, without following a link: each folder
 * below the root is checked before it is made, and the file must be absent or a regular file. A
 * link a checkout already holds would otherwise send a pulled definition anywhere on disk.
 */
export function writeInside(root: string, target: string, text: string): void {
  const rel = relativeInside(root, target);
  makeDirsInside(root, rel.split(sep).slice(0, -1));
  if (!['missing', 'file'].includes(kind(target))) {
    throw new ConfinedWriteError(`not written: ${rel} is not a regular file`);
  }
  writeFileSync(target, text);
}

/** Makes `dir` and the folders above it below `root` the same way, never through a link. */
export function mkdirInside(root: string, dir: string): void {
  makeDirsInside(root, relativeInside(root, dir).split(sep));
}

function relativeInside(root: string, path: string): string {
  const rel = relative(root, path);
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new ConfinedWriteError(`not written: ${path} is outside the checkout`);
  }
  return rel;
}

function makeDirsInside(root: string, parts: readonly string[]): void {
  let dir = root;
  for (const part of parts) {
    dir = join(dir, part);
    const found = kind(dir);
    if (found === 'missing') mkdirSync(dir);
    else if (found !== 'dir') {
      throw new ConfinedWriteError(
        `not written: ${relative(root, dir)} leads outside the checkout`,
      );
    }
  }
}
