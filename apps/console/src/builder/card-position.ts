/** Where a card sits on the canvas, in flow coordinates. Kept out of canvas.tsx so the pure draft and layout modules don't import a component file. */
export interface CardPosition {
  readonly x: number;
  readonly y: number;
}

/** The layout sidecar's coordinate range (REQ-313); a place past it fails the whole save. */
export const COORD_MAX = 1_000_000;

/** A place held inside the sidecar's range, so what is drawn is what is saved. */
export function withinLayout(at: CardPosition): CardPosition {
  const keep = (v: number): number => Math.min(COORD_MAX, Math.max(-COORD_MAX, v));
  return { x: keep(at.x), y: keep(at.y) };
}
