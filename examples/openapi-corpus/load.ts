import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import type { CorpusEntry } from './corpus.js';

const FETCH_TIMEOUT_MS = 60_000;
// Per user; written with `wx` to a fresh name and renamed into place, so a planted symlink is never
// followed and two runs filling a cold cache at once both succeed.
const cache = join(tmpdir(), `relay-openapi-corpus-${String(userInfo().uid)}`);

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/**
 * The entry's spec text, from the temp cache keyed by SHA-256 or else fetched from its pinned URL.
 * Bytes that don't hash to the pin are refused either way, so a moved file never reaches a test.
 */
export async function loadPinnedSpec(entry: CorpusEntry): Promise<string> {
  const file = join(cache, entry.sha256);
  if (existsSync(file)) {
    const cached = readFileSync(file);
    if (sha256(cached) === entry.sha256) return cached.toString('utf8');
  }
  const res = await fetch(entry.url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${entry.url} answered ${String(res.status)}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const got = sha256(bytes);
  if (got !== entry.sha256) throw new Error(`${entry.name} hashed to ${got}, not the pinned hash`);
  mkdirSync(cache, { recursive: true, mode: 0o700 });
  const staged = `${file}.${randomUUID()}`;
  writeFileSync(staged, bytes, { flag: 'wx', mode: 0o600 });
  renameSync(staged, file);
  return Buffer.from(bytes).toString('utf8');
}
