/**
 * One frame for every Base UI dialog (REQ-795, D-2601): the same hairline box, padding, width
 * steps and spring in, and a scrim that fades. A centred dialog scrolls as a whole; a top-anchored
 * one (palettes, the glossary) stays put and lets its list scroll, so the search field never moves.
 */
const FRAME = 'grid gap-3 rounded-dialog border border-border-strong bg-surface p-4 text-fg';

const WIDTH = {
  sm: 'w-[28rem]',
  md: 'w-[32rem]',
  lg: 'w-[36rem]',
  xl: 'w-[40rem]',
} as const;

const PLACE = {
  centre: 'top-1/2 -translate-y-1/2 max-h-[calc(100vh-2rem)] overflow-y-auto',
  top: 'top-[15vh] max-h-[70vh] overflow-hidden',
} as const;

export type DialogWidth = keyof typeof WIDTH;

/**
 * Dialogs sit on z-20, over the phone tab bar's z-10 (D-3313): the bar needs a layer of its own,
 * or the page's animated rows take its taps, and a dialog or sheet must still cover it.
 */
const LAYER = 'z-20';

export const DIALOG_BACKDROP = `fixed inset-0 ${LAYER} scrim scrim-fade`;

export function dialogPopup(opts: { width?: DialogWidth; at?: keyof typeof PLACE } = {}): string {
  const { width = 'sm', at = 'centre' } = opts;
  return `overlay-spring fixed ${LAYER} left-1/2 -translate-x-1/2 ${WIDTH[width]} max-w-[calc(100vw-2rem)] ${PLACE[at]} ${FRAME}`;
}

/** A sheet up from the bottom edge, as the preview's phone sheets (D-3313). */
export const BOTTOM_SHEET_POPUP =
  'sheet-up fixed z-20 inset-x-0 bottom-0 grid max-h-[85dvh] content-start gap-2 overflow-y-auto rounded-dialog border-t border-border-strong bg-surface p-4 pb-[calc(1rem+env(safe-area-inset-bottom,0))] text-fg';

/** A side sheet from the right edge, full height. */
export const SHEET_POPUP =
  'sheet-slide fixed z-20 top-0 right-0 grid h-full w-[36rem] max-w-full content-start gap-3 overflow-y-auto rounded-dialog border-l border-border-strong bg-surface p-4 text-fg';
