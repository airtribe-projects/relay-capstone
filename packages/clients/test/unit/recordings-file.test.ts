import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseRecordings } from '../../src/ai/recorded-provider.js';
import { openRecordingFile } from '../../src/ai/recordings-file.js';

describe('recordings file (REQ-551)', () => {
  it('REQ-551: a recordings file removed while the worker runs comes back readable by its owner only', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'relay-rec-')), 'answers.jsonl');
    const append = openRecordingFile(file);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    rmSync(file);
    const mask = process.umask(0o022);
    try {
      await append('{"a":1}\n');
    } finally {
      process.umask(mask);
    }
    expect(readFileSync(file, 'utf8')).toBe('{"a":1}\n');
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
  it('REQ-551: reopening keeps a whole last answer that lacks its newline and drops a cut-off one', async () => {
    const answer = (key: string) =>
      JSON.stringify({
        key: key.repeat(64),
        model: 'm',
        recorded_on: '2026-01-02',
        text: 't',
        usage: { prompt: 1, completion: 1 },
        finish_reason: 'stop',
      });
    const file = join(mkdtempSync(join(tmpdir(), 'relay-rec-')), 'answers.jsonl');
    writeFileSync(file, answer('a'));
    await openRecordingFile(file)(`${answer('b')}\n`);
    expect([...parseRecordings(readFileSync(file, 'utf8')).keys()]).toEqual([
      'a'.repeat(64),
      'b'.repeat(64),
    ]);
    writeFileSync(file, `${answer('a')}\n{"key":"cc`);
    await openRecordingFile(file)(`${answer('b')}\n`);
    expect(readFileSync(file, 'utf8')).toBe(`${answer('a')}\n${answer('b')}\n`);
  });
});
