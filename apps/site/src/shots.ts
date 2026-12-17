/** The console screens the gallery shows (REQ-398, D-3046), in page order. */
export const SHOTS = [
  { id: 'timeline', card: 'shot-timeline' },
  { id: 'inspector', card: 'shot-inspector' },
  { id: 'approval', card: 'shot-approval' },
  { id: 'ai', card: 'shot-ai' },
  { id: 'run', card: 'shot-run' },
] as const;

export type ShotId = (typeof SHOTS)[number]['id'];

export const THEMES = ['light', 'dark'] as const;
export type Theme = (typeof THEMES)[number];

export type ShotFormat = 'avif' | 'webp';

/** The file under public/shots/, served at /shots/. */
export function shotFile(id: ShotId, theme: Theme, format: ShotFormat): string {
  return `${id}-${theme}.${format}`;
}

/** Each image file's ceiling: lazy and below the fold, but still kept small (REQ-398). */
export const SHOT_MAX_BYTES = 120 * 1024;
