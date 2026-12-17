import { Dialog } from '@base-ui/react/dialog';
import type { JSX, ReactNode, RefObject } from 'react';
import type { NavItem } from './app-shell.js';
import { BOTTOM_SHEET_POPUP, DIALOG_BACKDROP } from './dialog-frame.js';
import { ChevronRight, ICON, X } from './icons.js';

/**
 * The phone's More sheet (D-3313): every page the tab bar leaves out, under the sidebar's group
 * labels, and the workspace switcher. Extrapolated from the preview's phone approval sheet.
 */
export function MoreSheet(props: {
  items: readonly NavItem[];
  workspace?: ReactNode;
  trigger: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
}): JSX.Element {
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) props.onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className={DIALOG_BACKDROP} />
        <Dialog.Popup finalFocus={props.trigger} className={BOTTOM_SHEET_POPUP}>
          <div className="flex items-center justify-between">
            <Dialog.Title className="m-0 text-base">More</Dialog.Title>
            {/* Escape and the backdrop aren't easy to reach with a touch screen reader. */}
            <Dialog.Close className="grid size-8 cursor-pointer place-items-center rounded-control border-0 bg-transparent p-0 text-fg-muted hover:bg-hover hover:text-fg">
              <X {...ICON} size={16} aria-hidden="true" />
              <span className="sr-only">Close</span>
            </Dialog.Close>
          </div>
          <div className="grid [&_[data-workspace-card]]:m-0">{props.workspace}</div>
          <ul className="m-0 grid list-none gap-px p-0">
            {props.items.map((item, i) => {
              const opensGroup =
                item.group !== undefined && item.group !== props.items[i - 1]?.group;
              const Icon = item.icon;
              return (
                <li key={item.href} className="grid">
                  {opensGroup && (
                    <p className="m-0 px-2 pt-3 pb-1 label-caps text-fg-subtle">{item.group}</p>
                  )}
                  <a
                    href={item.href}
                    aria-current={item.current ? 'page' : undefined}
                    onClick={props.onClose}
                    className="flex min-h-11 items-center gap-2.5 rounded-control px-2 text-sm text-fg no-underline hover:bg-hover aria-[current=page]:bg-subtle aria-[current=page]:font-semibold"
                  >
                    <Icon {...ICON} size={16} aria-hidden="true" className="text-fg-muted" />
                    <span className="flex-1">{item.label}</span>
                    {item.off === true && (
                      <span className="font-mono text-2xs text-fg-subtle">
                        <span className="sr-only">, </span>Off
                      </span>
                    )}
                    <ChevronRight
                      {...ICON}
                      size={14}
                      aria-hidden="true"
                      className="text-fg-subtle"
                    />
                  </a>
                </li>
              );
            })}
          </ul>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
