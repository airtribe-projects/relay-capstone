import { Fragment, useId, useLayoutEffect, useRef, type JSX, type ReactNode } from 'react';
import type { RelayProfile } from '@relay/contract';
import { animate } from '../motion/animate.js';
import { openPalette } from '../app/shortcut-help.js';
import { Badge } from './badge.js';
import { ICON, PanelLeftClose, PanelLeftOpen, Search, type LucideIcon } from './icons.js';
import { TraceMark } from './trace-mark.js';
import { PhoneTabBar, usePhone } from './phone-tabbar.js';
import { ShellChromeContext } from './shell-slot.js';

export interface NavItem {
  label: string;
  href: string;
  current: boolean;
  icon: LucideIcon;
  /** The group label the item sits under; the everyday sections have none. */
  group?: string;
  /** The feature is off here: the item still shows, marked, and its page says how to turn it on. */
  off?: boolean;
  /** How many wait here, as shown ("3", "50+"); absent at 0. Off wins over it (D-3130). */
  count?: string;
}

/**
 * The sidebar column from md up. It stays in view while the page scrolls, at the viewport's
 * height with its own scroll (D-2990); a phone shows its nav as a strip instead (`contents`).
 */
const SIDEBAR_COLUMN =
  'md:order-none md:sticky md:top-0 md:flex md:h-dvh md:flex-col md:self-start md:overflow-y-auto md:border-r md:border-border md:bg-surface';

/** The app preview's nav `.badge`: mono 11/18, at least 20 px, 5 px sides, at the row's end. */
const NAV_BADGE = 'ml-auto min-w-5 px-1.25 text-center font-mono text-2xs leading-4.5 max-md:ml-1';
/** On the rail the count sits over the icon's corner, smaller (D-3133). */
const RAIL_COUNT = 'md:absolute md:-top-0.5 md:right-0.5 md:min-w-4 md:px-0.5 md:leading-4';
/** On the rail Off is a small dot in the icon's corner, its word kept for screen readers. */
const RAIL_OFF = 'md:absolute md:top-1 md:right-1 md:size-1.5 md:min-w-0 md:p-0';

const PROFILE_SHORT: Record<RelayProfile, string> = {
  production: 'prod',
  graded: 'graded',
};

/**
 * The profile the api runs under, as the app preview's dashed mono chip (D-3311, supersedes the
 * danger badge of #662): the same quiet chip for every profile, its full name for screen readers.
 */
export function EnvironmentBadge(props: { profile: RelayProfile }): JSX.Element {
  return (
    <span
      data-profile={props.profile}
      title={`Environment: ${props.profile}`}
      className="inline-flex h-5.5 items-center rounded-control border border-dashed border-border-strong px-2 font-mono text-2xs leading-5.5 font-medium whitespace-nowrap text-fg-muted max-sm:sr-only"
    >
      <span className="visually-hidden">Environment: {props.profile}</span>
      <span aria-hidden="true">{PROFILE_SHORT[props.profile]}</span>
    </span>
  );
}

/**
 * The top bar's search box: opens the command palette, as Ctrl+K does (D-2282). Below lg it is
 * the preview's search icon alone, the same button (D-3311).
 */
function SearchBox(): JSX.Element {
  return (
    <button
      type="button"
      data-search-box=""
      onClick={(event) => {
        openPalette(event.currentTarget);
      }}
      className="flex size-8 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-control border border-transparent bg-transparent text-left text-sm text-fg-subtle hover:bg-hover lg:h-8 lg:w-56 lg:justify-start lg:border-border lg:bg-bg lg:px-2.5 lg:hover:border-border-strong lg:hover:bg-bg xl:w-72"
    >
      <Search {...ICON} size={16} className="shrink-0" />
      <span className="flex-1 max-lg:sr-only">Search or jump to…</span>
      <kbd className="hidden rounded-control border border-b-2 border-border bg-subtle px-1 font-mono text-[11px] text-fg-muted lg:inline">
        Ctrl K
      </kbd>
    </button>
  );
}

/**
 * The console frame (REQ-241), laid out like the app preview from md up (D-2282): a full-height
 * sidebar with the product row and the main navigation, and beside it a top bar with the page's
 * title, a search box for the command palette, the environment and who is signed in, over the
 * page in a width-capped main region. A phone keeps one top bar over a scrolling nav strip.
 *
 * The top bar scrolls with the page (D-156, D-390), so a focused control can never sit underneath
 * it (WCAG 2.4.11). From md up the sidebar column alone stays in view (D-2990): it sits beside
 * the page, never over it, so it cannot cover a focused control either.
 */
export function AppShell(props: {
  nav: readonly NavItem[];
  /** The environment badge, when known. */
  environment?: ReactNode;
  /** The workspace card under the brand row (D-3135); a session's only. */
  workspace?: ReactNode;
  /** The queue footer at the sidebar's foot (D-3131); an owner's or admin's only. */
  footer?: ReactNode;
  user: ReactNode;
  /** The bell, then the account button, at the bar's end (D-3311); a session's only. */
  bell?: ReactNode;
  account?: ReactNode;
  /** The page's name for the top bar; absent on a token tab, which keeps v1's bar. */
  /** The top bar's crumbs, the page last (D-3323). */
  title?: readonly string[] | undefined;
  /** A full-bleed page (the builder): no nav, no top bar and no width cap (D-1984, D-3207). */
  focus?: boolean;
  /**
   * The sidebar as an icon rail from md up (D-3133), and its toggle; a token tab passes neither
   * and keeps the full sidebar. Phones keep their strip either way.
   */
  collapsed?: boolean;
  onCollapsedChange?: ((collapsed: boolean) => void) | undefined;
  children: ReactNode;
}): JSX.Element {
  const focus = props.focus === true;
  const rail = props.collapsed === true;
  const navId = useId();
  // A session's phone gets the preview's tab bar; a token tab keeps its strip (D-3313).
  const tabbar = usePhone() && !focus && props.onCollapsedChange !== undefined;
  const crumbs = props.title;
  const main = useRef<HTMLElement>(null);
  const nav = useRef<HTMLElement>(null);
  // The rail moves the rows, so the mark is measured again after a toggle and slides with them.
  useSlidingMark(nav, props.nav.find((item) => item.current)?.href ?? null, rail);
  const brand = (
    <>
      <TraceMark plot />
      <span>relay</span>
      <span aria-hidden="true" className="ml-0.5 inline-block h-3.5 w-[7px] bg-accent" />
    </>
  );
  return (
    <div
      className={`flex min-h-screen flex-col bg-bg text-fg md:grid ${focus ? 'md:grid-cols-1' : rail ? 'md:grid-cols-[3.5rem_minmax(0,1fr)]' : 'md:grid-cols-[14.5rem_minmax(0,1fr)]'}`}
    >
      {/* An href of #main would be read as a console route, so the link moves focus itself. */}
      <a
        href="#main"
        className="absolute top-2 left-2 z-10 -translate-y-16 bg-primary px-3 py-1 text-on-primary no-underline focus:translate-y-0"
        onClick={(event) => {
          // A new-tab or modified click is left to the browser.
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          main.current?.focus();
        }}
      >
        Skip to main content
      </a>
      {/* A phone shows this column's nav as a strip under the top bar (order-2); md up, a sidebar. */}
      <div
        // The builder owns the whole viewport, as in the preview; its strip leads back (D-3207).
        className={`order-2 contents ${SIDEBAR_COLUMN} ${focus ? 'hidden!' : ''}`}
      >
        {props.onCollapsedChange === undefined ? (
          <p
            aria-hidden="true"
            className={`m-0 hidden h-14 shrink-0 items-center gap-1.5 border-b border-border font-mono text-base font-medium lowercase md:flex ${rail ? 'justify-center' : 'px-4'}`}
          >
            {rail ? <TraceMark plot /> : brand}
          </p>
        ) : (
          <div
            className={`relative hidden h-14 shrink-0 items-center gap-1.5 border-b border-border font-mono text-base font-medium lowercase md:flex ${rail ? 'justify-center' : 'px-4'}`}
          >
            {/* The mark is where people reach for the toggle, so it is one too (D-2990). */}
            <SidebarToggle
              rail={rail}
              controls={navId}
              onToggle={() => props.onCollapsedChange?.(!rail)}
              brand
            />
            {/* The wordmark is a logo, not a label, so it stays out of the button's name; the
                button's hit area still covers it. */}
            {!rail && (
              <span aria-hidden="true" className="inline-flex items-center gap-1.5">
                relay
                <span className="ml-0.5 inline-block h-3.5 w-[7px] bg-accent" />
              </span>
            )}
          </div>
        )}
        {/* On a phone the sheet shows the workspace, but the switcher's sign-in, tab-pinning and
            linked-workspace effects must run all the time, so it stays mounted here, hidden (D-3313). */}
        {tabbar ? <div hidden>{props.workspace}</div> : props.workspace}
        {/* One scrolling strip on a phone; below 24rem (320 px, 400% zoom) it wraps, as reflow (WCAG 1.4.10) asks. */}
        <nav
          ref={nav}
          id={navId}
          aria-label="Main"
          // md:order-none: the strip's order-2 would otherwise put the nav under the column's foot.
          className={`order-2 flex flex-nowrap gap-1 overflow-x-auto ${tabbar ? 'max-md:hidden' : ''} border-b border-border bg-surface px-2 py-2 max-[24rem]:flex-wrap max-[24rem]:overflow-x-visible md:order-none md:flex-col md:items-stretch md:gap-px md:overflow-x-visible md:border-b-0 md:p-2`}
        >
          {props.nav.map((item, i) => {
            const Icon = item.icon;
            const opensGroup = item.group !== undefined && item.group !== props.nav[i - 1]?.group;
            return (
              <Fragment key={item.href}>
                {/* A label only where the nav is a column; the one-row phone strip has no room. */}
                {/* On the rail a hairline stands in for the label, which screen readers still get. */}
                {opensGroup && (
                  <p
                    data-nav-group
                    className={`m-0 hidden label-caps text-fg-subtle md:block ${rail ? 'md:sr-only' : 'px-2 pt-3.5 pb-1'}`}
                  >
                    {item.group}
                  </p>
                )}
                {opensGroup && rail && (
                  <span
                    data-nav-rule=""
                    aria-hidden="true"
                    className="mx-1 my-2 hidden border-t border-border md:block"
                  />
                )}
                <a
                  href={item.href}
                  aria-current={item.current ? 'page' : undefined}
                  // The rail's tooltip, since the words are out of view there.
                  title={
                    rail ? (item.off === true ? `${item.label} (off)` : item.label) : undefined
                  }
                  className={`${rail ? 'md:justify-center md:px-0 ' : ''}flex min-h-8 shrink-0 items-center gap-2.5 rounded-control max-sm:px-1.5 whitespace-nowrap md:whitespace-normal border-b-2 border-transparent md:border-b-0 md:border-l-2 px-2 font-medium text-fg-muted no-underline hover:bg-subtle hover:text-fg aria-[current=page]:bg-subtle aria-[current=page]:text-fg forced-colors:aria-[current=page]:border-[CanvasText] relative`}
                >
                  {/* Words only on a phone, so the four everyday sections fit the strip without scrolling. */}
                  <Icon {...ICON} size={16} className="shrink-0 max-sm:hidden" />
                  <span data-nav-label="" className={rail ? 'md:sr-only' : undefined}>
                    {item.label}
                  </span>
                  {item.off === true && (
                    <>
                      {/* A real space between, so every reader names it "Templates, Off". */}
                      <span className="sr-only">,</span>{' '}
                      <Badge
                        tone="neutral"
                        look="soft"
                        size="none"
                        data-nav-off=""
                        className={`${NAV_BADGE} ${rail ? RAIL_OFF : ''}`}
                      >
                        {/* On the rail a dot marks it; the word stays for screen readers. */}
                        <span className={rail ? 'md:sr-only' : undefined}>Off</span>
                      </Badge>
                    </>
                  )}
                  {item.off !== true && item.count !== undefined && (
                    <>
                      {/* One phrase for readers, so the link is named "Approvals, 3 waiting". */}
                      <span className="sr-only">, {item.count} waiting</span>
                      <Badge
                        tone="warn"
                        look="soft"
                        size="none"
                        aria-hidden="true"
                        data-nav-count=""
                        className={`${NAV_BADGE} ${rail ? RAIL_COUNT : ''}`}
                      >
                        {item.count}
                      </Badge>
                    </>
                  )}
                  {item.current && (
                    <span
                      data-nav-mark=""
                      aria-hidden="true"
                      className="absolute origin-top-left bg-accent forced-colors:hidden max-md:inset-x-0 max-md:-bottom-0.5 max-md:h-0.5 md:inset-y-1.5 md:-left-2.5 md:w-0.5"
                    />
                  )}
                </a>
              </Fragment>
            );
          })}
        </nav>
        {/* The foot of the column: the queue footer, then the toggle, pushed down together. */}
        <div className="mt-auto hidden md:block">
          {!rail && props.footer}
          {props.onCollapsedChange !== undefined && (
            <SidebarToggle
              rail={rail}
              controls={navId}
              onToggle={() => props.onCollapsedChange?.(!rail)}
            />
          )}
        </div>
      </div>
      <div className="order-1 contents md:order-none md:flex md:min-w-0 md:flex-col">
        {/* A full-bleed page draws its own bar; the shell's would be a second one (D-3207). */}
        {!focus && (
          <header className="order-1 flex h-14 min-w-0 flex-nowrap items-center gap-2.5 border-b border-border bg-surface px-4 md:px-6">
            {/* Below sm the mark goes alone, so the bar fits 320 px without sideways scroll. */}
            <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-sm font-medium lowercase md:hidden">
              <TraceMark plot />
              <span className="max-sm:sr-only">relay</span>
              <span
                aria-hidden="true"
                className="ml-0.5 inline-block h-3.5 w-[7px] bg-accent max-sm:hidden"
              />
            </span>
            {crumbs !== undefined && (
              // The preview's crumbs: muted parents and a slash, the page in bold; a phone keeps
              // only the page (D-3323).
              <span
                data-page-title=""
                className="flex min-w-0 items-center gap-2 text-sm whitespace-nowrap text-fg-muted"
              >
                {crumbs.map((part, i) =>
                  i === crumbs.length - 1 ? (
                    <span key={i} className="min-w-0 truncate font-semibold text-fg">
                      {part}
                    </span>
                  ) : (
                    <span key={i} className="contents max-md:hidden">
                      <span className="shrink-0">{part}</span>
                      <span className="text-border-strong">{' / '}</span>
                    </span>
                  ),
                )}
              </span>
            )}
            {/* One row always, as in the preview (D-3311): the controls never wrap under the title. */}
            <div className="ml-auto flex shrink-0 items-center gap-1.5">
              {props.title !== undefined && <SearchBox />}
              {props.environment}
              {props.user}
              {/* With the tab bar, the Approvals tab carries the count, so the bell would repeat it. */}
              {tabbar ? <span className="contents max-md:hidden">{props.bell}</span> : props.bell}
              {props.account}
            </div>
          </header>
        )}
        {/* Capped but left-aligned, so a wide screen's spare room sits at the far edge, not between the nav and the page (#662). */}
        <main
          id="main"
          ref={main}
          tabIndex={-1}
          className={`relative isolate order-3 w-full min-w-0 flex-1 px-4 py-4 wrap-anywhere md:px-7 md:py-6 ${focus ? '' : 'max-w-[90rem]'} ${tabbar ? 'pb-24' : ''}`}
        >
          <ShellChromeContext
            value={
              focus
                ? {
                    environment: props.environment,
                    user: (
                      <>
                        {props.user}
                        {props.account}
                      </>
                    ),
                  }
                : null
            }
          >
            {props.children}
          </ShellChromeContext>
        </main>
      </div>
      {tabbar && <PhoneTabBar nav={props.nav} workspace={props.workspace} />}
    </div>
  );
}

/**
 * Collapses the sidebar to its icon rail and back (D-3133): a real button, named for its action.
 * As the brand, it is the product row's mark instead of the foot control (D-2990).
 */
function SidebarToggle(props: {
  rail: boolean;
  controls: string;
  onToggle: () => void;
  brand?: boolean;
}): JSX.Element {
  const label = props.rail ? 'Expand sidebar' : 'Collapse sidebar';
  const Icon = props.rail ? PanelLeftOpen : PanelLeftClose;
  if (props.brand === true) {
    return (
      <button
        type="button"
        data-brand-toggle=""
        aria-expanded={!props.rail}
        aria-controls={props.controls}
        aria-label={label}
        title={label}
        onClick={props.onToggle}
        // A bare button is the primary one (global.css); this one is the plain mark. The ::after
        // stretches its hit area over the whole product row, wordmark included.
        className="grid min-h-8 min-w-8 cursor-pointer place-items-center rounded-control border-0 bg-transparent p-0 text-fg after:absolute after:inset-0 hover:bg-subtle"
      >
        <TraceMark plot />
      </button>
    );
  }
  // A bare button is the primary one (global.css), so the toggle sets the sidebar's own surface,
  // border and weight; on the primary fill its muted label failed contrast.
  return (
    <button
      type="button"
      aria-expanded={!props.rail}
      aria-controls={props.controls}
      title={props.rail ? label : undefined}
      onClick={props.onToggle}
      className={`flex min-h-10 w-full cursor-pointer items-center gap-2.5 rounded-control border-x-0 border-t border-b-0 border-border bg-surface py-0 text-sm font-normal text-fg-muted hover:bg-subtle hover:text-fg ${props.rail ? 'justify-center px-0' : 'px-4'}`}
    >
      <Icon {...ICON} size={16} className="shrink-0" />
      <span className={props.rail ? 'sr-only' : undefined}>{label}</span>
    </button>
  );
}

/** Where the mark sat, relative to the nav, so a page scroll between two moves doesn't count. */
interface MarkBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

function markBox(nav: HTMLElement): MarkBox | null {
  const mark = nav.querySelector('[data-nav-mark]');
  if (mark === null) return null;
  const outer = nav.getBoundingClientRect();
  const box = mark.getBoundingClientRect();
  return { x: box.left - outer.left, y: box.top - outer.top, width: box.width, height: box.height };
}

/**
 * The current section's mark slides from the section left behind (ADR-0013): the new mark
 * starts where the old one was, by transform alone, and settles at `--dur-base`. The first paint
 * and cut motion (REQ-348) just show it in place.
 */
function useSlidingMark(
  nav: { readonly current: HTMLElement | null },
  current: string | null,
  rail: boolean,
): void {
  const last = useRef<MarkBox | null>(null);
  useLayoutEffect(() => {
    const root = nav.current;
    if (root === null) return;
    const before = last.current;
    const after = markBox(root);
    last.current = after;
    const mark = root.querySelector('[data-nav-mark]');
    if (before === null || after === null || mark === null) return;
    const dx = before.x - after.x;
    const dy = before.y - after.y;
    if (dx === 0 && dy === 0) return;
    const sx = after.width === 0 ? 1 : before.width / after.width;
    const sy = after.height === 0 ? 1 : before.height / after.height;
    const motion = animate(
      mark,
      {
        transform: [
          `translate(${String(dx)}px, ${String(dy)}px) scale(${String(sx)}, ${String(sy)})`,
          'none',
        ],
      },
      { speed: 'base' },
    );
    return () => {
      motion.stop();
    };
  }, [nav, current, rail]);
}
