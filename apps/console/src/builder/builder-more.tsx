import { Popover } from '@base-ui/react/popover';
import { useState, type JSX } from 'react';
import { useLive } from '../app/live.js';
import { buttonClass } from '../components/button.js';
import { POPOVER } from '../components/card.js';
import { Ellipsis, ICON } from '../components/icons.js';
import type { ShellChrome } from '../components/shell-slot.js';

/**
 * The builder bar's overflow (D-3207): the shell draws no top bar here, so the environment, the
 * live pause (WCAG 2.2.2) and the account menu with sign-out sit behind one ghost icon button,
 * drawn like the preview's ghost icon buttons.
 */
export function BuilderMore(props: { chrome: ShellChrome }): JSX.Element {
  const live = useLive();
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root modal={false} open={open} onOpenChange={setOpen}>
      {/* Paused is said in the bar too, so it never hides behind a closed menu (WCAG 2.2.2). */}
      {live?.paused === true && (
        <span
          data-live-paused=""
          className="inline-flex h-6 shrink-0 items-center rounded-control bg-warning-subtle px-2 text-xs font-medium text-warning-text"
        >
          Live updates paused
        </span>
      )}
      <Popover.Trigger
        aria-label="More"
        title="More: workspace, live updates and account"
        className={buttonClass('ghost', 'size-8 px-0! text-fg-muted')}
      >
        <Ellipsis {...ICON} size={16} />
      </Popover.Trigger>
      {/* Kept mounted, so the live line keeps announcing a lost connection while it is closed. */}
      <Popover.Portal keepMounted>
        <Popover.Positioner side="bottom" align="end" sideOffset={4} className="z-20">
          <Popover.Popup
            data-builder-more=""
            /*
             * Closed, it is still mounted, and a dialog in the page reads as an open popup to the
             * console's shortcuts, which then stay quiet (REQ-514). It is a dialog only when open.
             */
            role={open ? 'dialog' : 'none'}
            className={`grid w-72 justify-items-start gap-3 ${POPOVER}`}
          >
            <Popover.Title className="m-0 label-caps text-fg-subtle">
              Workspace and account
            </Popover.Title>
            <div className="flex flex-wrap items-center gap-2">{props.chrome.environment}</div>
            {props.chrome.user}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
