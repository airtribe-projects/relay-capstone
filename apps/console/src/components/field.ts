/**
 * Class lists for form fields outside the settings forms (REQ-795, D-2602). A builder or
 * dialog input fills its column; a filter label stacks its caption over the control.
 */
export const FIELD_INPUT = 'w-full rounded-control border px-2 py-1';

export const FILTER_LABEL = 'grid gap-1 label-caps text-fg-muted';

/** A field that takes code or ids: mono at the small size. Add `w-full` where it fills a column. */
export const FIELD_CODE = 'rounded-control border px-2 py-1 font-mono text-xs';

/** A free-text box, such as a comment. */
export const FIELD_TEXTAREA =
  'w-full rounded-control border border-border-strong bg-surface p-2 text-sm';

/** One digit of a one-time code: the six boxes of sign-in and two-step set-up. */
export const FIELD_DIGIT =
  'h-11 w-full rounded-control border border-border-strong bg-surface p-0 text-center font-mono text-lg font-medium text-fg aria-invalid:border-danger-solid';

/** The app preview's `.field` label: a 13 px caption stacked over its control (D-3360). */
export const FIELD_LABEL = 'grid gap-1.5 text-label font-medium text-fg';

/** The app preview's `.input`: 36 px tall and full width, for forms that fill a panel (D-3360). */
export const FIELD_BOX =
  'min-h-9 w-full rounded-control border border-border-strong bg-surface px-2.5 text-sm font-normal';
