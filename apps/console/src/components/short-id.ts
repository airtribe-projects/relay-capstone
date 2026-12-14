// No imports: the shell's top bar names a run with these, so they stay out of the tooltip's chunk.

const KEEP_HEAD = 8;
const KEEP_TAIL = 6;

/**
 * An id shortened in the middle, keeping the prefix and the end people compare by
 * ("run_01HX…3F9A2C"); ids up to 16 characters show whole.
 */
export function middleTruncate(id: string): string {
  return id.length <= KEEP_HEAD + KEEP_TAIL + 2
    ? id
    : `${id.slice(0, KEEP_HEAD)}…${id.slice(-KEEP_TAIL)}`;
}

/**
 * A run id as the app preview titles a run: the first eight hex digits of `run_<uuid>`
 * ("b73e0c21"). Any other id falls back to the middle-truncated form (D-3203).
 */
export function shortRunId(id: string): string {
  const m = /^run_([0-9a-f]{8})-[0-9a-f-]{27}$/i.exec(id);
  return m?.[1] ?? middleTruncate(id);
}
