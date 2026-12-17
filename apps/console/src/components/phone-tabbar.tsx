import { lazy, Suspense, useEffect, useRef, useState, type JSX, type ReactNode } from 'react';
import type { NavItem } from './app-shell.js';
import { Ellipsis, ICON } from './icons.js';
import { SectionBoundary } from './section-boundary.js';

const MoreSheet = lazy(async () => {
  const m = await import('./more-sheet.js');
  return { default: m.MoreSheet };
});

/**
 * Pinned to the bottom edge like the preview's phone tabs; the page pads itself clear (D-3313).
 * On z-10, or the runs list's animated rows take its taps; dialogs sit above it on z-20.
 */
const TAB_BAR = 'fixed inset-x-0 bottom-0 z-10 grid grid-cols-5 border-t border-border bg-surface';

/** Below md (48rem), where the preview swaps the sidebar for a tab bar (D-3313). */
const PHONE_QUERY = '(max-width: 47.99rem)';

/** Whether the viewport is a phone's. Without matchMedia (jsdom) it is not, so tests see md up. */
export function usePhone(): boolean {
  const [phone, setPhone] = useState(
    () => typeof window.matchMedia === 'function' && window.matchMedia(PHONE_QUERY).matches,
  );
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const media = window.matchMedia(PHONE_QUERY);
    const onChange = (): void => {
      setPhone(media.matches);
    };
    onChange();
    media.addEventListener('change', onChange);
    return () => {
      media.removeEventListener('change', onChange);
    };
  }, []);
  return phone;
}

/** The preview's four tabs, found in the nav by label; More holds everything else. */
const TABS = [
  { label: 'Overview', tab: 'Home' },
  { label: 'Runs', tab: 'Runs' },
  { label: 'Approvals', tab: 'Approvals' },
  { label: 'Workflows', tab: 'Workflows' },
] as const;

const TAB =
  'relative grid min-h-14 content-center justify-items-center gap-0.5 px-1 text-2xs text-fg-subtle no-underline aria-[current=page]:text-fg';

/**
 * The app preview's phone shell (D-3313): a tab bar fixed to the foot with Home, Runs,
 * Approvals and Workflows, and More, a sheet from the bottom with every other page and the
 * workspace. The bar never covers a focused control: the page keeps room for it, and focus
 * scrolls clear of it (scroll-padding, WCAG 2.4.11).
 */
export function PhoneTabBar(props: {
  nav: readonly NavItem[];
  workspace?: ReactNode;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  // Back or a link elsewhere moves the page under an open sheet; it would then name a page
  // that's gone, and its own switcher would ask about a new workspace link a second time.
  useEffect(() => {
    if (!open) return;
    const shut = (): void => {
      setOpen(false);
    };
    window.addEventListener('hashchange', shut);
    return () => {
      window.removeEventListener('hashchange', shut);
    };
  }, [open]);
  const more = useRef<HTMLButtonElement>(null);
  const tabs = TABS.flatMap((t) => {
    const item = props.nav.find((n) => n.label === t.label);
    return item === undefined ? [] : [{ ...t, item }];
  });
  const inTabs = new Set(tabs.map((t) => t.item.href));
  const rest = props.nav.filter((n) => !inTabs.has(n.href));
  const moreCurrent = rest.some((n) => n.current);
  return (
    <>
      <nav aria-label="Tabs" data-tabbar="" className={TAB_BAR}>
        {tabs.map(({ tab, item }) => {
          const Icon = item.icon;
          return (
            <a
              key={item.href}
              href={item.href}
              aria-current={item.current ? 'page' : undefined}
              className={TAB}
            >
              {item.current && (
                <span aria-hidden="true" className="absolute inset-x-[30%] top-0 h-0.5 bg-accent" />
              )}
              <Icon {...ICON} size={18} aria-hidden="true" />
              <span>{tab}</span>
              {item.count !== undefined && item.off !== true && (
                <span
                  aria-hidden="true"
                  className="absolute top-1.5 left-[calc(50%+0.375rem)] min-w-4 rounded-control bg-warning-subtle px-1 text-center font-mono text-2xs leading-4 text-warning-text"
                >
                  {item.count}
                </span>
              )}
              {item.count !== undefined && item.off !== true && (
                <span className="sr-only">, {item.count} waiting</span>
              )}
            </a>
          );
        })}
        <button
          ref={more}
          type="button"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-current={moreCurrent ? 'page' : undefined}
          onClick={() => {
            setOpen(true);
          }}
          className={`${TAB} cursor-pointer border-0 bg-transparent`}
        >
          {moreCurrent && (
            <span aria-hidden="true" className="absolute inset-x-[30%] top-0 h-0.5 bg-accent" />
          )}
          <Ellipsis {...ICON} size={18} aria-hidden="true" />
          <span>More</span>
        </button>
      </nav>
      {/* The sheet is its own chunk, so the dialog code stays off the first load (D-3313). */}
      {open && (
        // An old tab after a deploy can miss the chunk; that must not take the shell down.
        <SectionBoundary fallback="The menu couldn’t load. Reload the page to use it.">
          <Suspense fallback={null}>
            <MoreSheet
              items={rest}
              workspace={props.workspace}
              trigger={more}
              onClose={() => {
                setOpen(false);
              }}
            />
          </Suspense>
        </SectionBoundary>
      )}
    </>
  );
}
