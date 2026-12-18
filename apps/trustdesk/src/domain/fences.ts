const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/**
 * For each line, whether it belongs to a code fence (its opening and closing lines included).
 * A fence closes only on the same character, at least as long, alone on its line.
 */
export function fencedLines(lines: readonly string[]): boolean[] {
  let fence: string | undefined;
  return lines.map((line) => {
    const marker = FENCE.exec(line)?.[1];
    if (fence === undefined) {
      fence = marker;
      return marker !== undefined;
    }
    if (
      marker !== undefined &&
      marker[0] === fence[0] &&
      marker.length >= fence.length &&
      line.trim() === marker
    )
      fence = undefined;
    return true;
  });
}
