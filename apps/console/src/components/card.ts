/**
 * Box class lists (REQ-795, D-2603). A titled block is `Panel`; these are for the rest: an
 * untitled card on the page, a menu's popup and a popover. Hairline on the page, strong edge
 * plus the popover shadow for anything that floats over it.
 */
export const CARD = 'rounded-control border border-border bg-surface p-3';
/**
 * The app preview's link card (`.panel.li`, D-3216): a tile, a title over one line of help and a
 * chevron, the whole card one link or button.
 */
export const LINK_CARD =
  'grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 rounded-control border border-border bg-surface px-4 py-3 text-left text-sm text-fg no-underline';

export const MENU_POPUP =
  'max-w-[calc(100vw-2rem)] rounded-control border border-border-strong bg-surface p-1 text-sm shadow-popover';

/** The preview's filter chip: a small bordered toggle, accent-filled when on (D-3316). */
export function filterChipClass(on: boolean): string {
  return `h-6.5 rounded-control border px-2.5 text-xs ${on ? 'border-accent bg-accent-subtle text-accent-text' : 'border-border bg-surface text-fg-muted hover:text-fg'}`;
}

/** A row of a menu popup: a link or an action, highlighted as the pointer or keys reach it. */
export const MENU_ITEM =
  'block cursor-pointer rounded-control px-2 py-1 text-fg no-underline data-highlighted:bg-hover';

export const POPOVER =
  'rounded-control border border-border-strong bg-surface p-3 text-sm shadow-popover';

/** A card floating in the signed-out pages' art, raised like a popover. */
export const ART_CARD = 'rounded-control border border-border bg-surface shadow-popover';
