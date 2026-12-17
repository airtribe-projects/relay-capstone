import { MOTION } from '../motion/tokens.js';
import { prefersReducedMotion } from '../motion/reduced.js';
import { takesText } from '../app/view.js';

export type ViewAction = 'in' | 'out' | 'actual' | 'fit';

/** Keys shown on the toolbar buttons (`aria-keyshortcuts`) and read by `viewActionFor`. */
export const VIEW_KEYS = { in: '=', out: '-', actual: '0', fit: 'F' } as const;

/**
 * The canvas zoom key for a key press inside the canvas, if it is one (REQ-515). Shift is
 * allowed because "+" needs it on most layouts; Ctrl, Cmd and Alt are left to the browser.
 */
export function viewActionFor(event: KeyboardEvent): ViewAction | null {
  if (event.defaultPrevented || event.isComposing) return null;
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (takesText(event.target)) return null;
  switch (event.key) {
    case '=':
    case '+':
      return 'in';
    case '-':
      return 'out';
    case '0':
      return 'actual';
    case 'f':
    case 'F':
      return 'fit';
    default:
      return null;
  }
}

/** How long a zoom or pan the person asked for takes: the "base" motion token, or none. */
export function viewDuration(): number {
  return prefersReducedMotion() ? 0 : MOTION.base;
}

/** Room for the search and zoom panels above and the map below, so no card opens under them. */
export const FIT_PADDING = { top: '72px', bottom: '48px', x: '24px' } as const;

/** FIT_PADDING in pixels, for the arithmetic of `openingView`. */
const PAD = { top: 72, bottom: 48, x: 24 } as const;
/** The lowest zoom the builder opens at: below it card text is under 10 px (D-1980). */
export const OPENING_MIN_ZOOM = 0.85;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type OpeningView =
  { kind: 'fit' } | { kind: 'viewport'; x: number; y: number; zoom: number };

/**
 * How the builder opens (REQ-326, D-3023). A flow that fits at 0.85 or more is fitted as before.
 * A larger one opens at 0.85 with the trigger card centred across the pane and just below the top
 * padding, so the start of the flow is what shows. Unknown sizes fall back to the fit.
 */
export function openingView(
  bounds: Rect,
  trigger: Rect,
  pane: { width: number; height: number },
): OpeningView {
  const room = { w: pane.width - 2 * PAD.x, h: pane.height - PAD.top - PAD.bottom };
  if (room.w <= 0 || room.h <= 0 || bounds.width <= 0 || bounds.height <= 0) {
    return { kind: 'fit' };
  }
  if (Math.min(room.w / bounds.width, room.h / bounds.height) >= OPENING_MIN_ZOOM) {
    return { kind: 'fit' };
  }
  const zoom = OPENING_MIN_ZOOM;
  return {
    kind: 'viewport',
    zoom,
    x: pane.width / 2 - (trigger.x + trigger.width / 2) * zoom,
    y: PAD.top - trigger.y * zoom,
  };
}
