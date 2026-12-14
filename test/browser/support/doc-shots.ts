/** The README's console screenshots (REQ-797, D-3166), in the order its Console table shows them. */
export const DOC_SHOTS = ['run-waiting', 'approvals', 'run-failed', 'runs', 'builder'] as const;

export type DocShotId = (typeof DOC_SHOTS)[number];

/** The file's path from the repo root, as the README links it. */
export function docShotFile(id: DocShotId): string {
  return `docs/images/console-${id}.png`;
}

/** Each README picture's ceiling, so the README stays quick to load on GitHub and the wiki. */
export const DOC_SHOT_MAX_BYTES = 120 * 1024;

/** The width the README pictures are taken at, light theme, one device pixel per CSS pixel. */
export const DOC_SHOT_VIEWPORT = { width: 1280, height: 800 } as const;
