import { Dialog } from '@base-ui/react/dialog';
import { useEffect, useId, useRef, useState, type JSX, type KeyboardEvent } from 'react';
import { useAnnounce } from '../app/announcer.js';
import type { OpenDialog } from '../app/keyboard-shortcuts.js';
import { hrefFor } from '../app/router.js';
import { buttonClass } from './button.js';
import {
  ChevronRight,
  ICON,
  Keyboard,
  CircleQuestionMark,
  Monitor,
  Palette as PaletteIcon,
  Play,
  Workflow,
  type LucideIcon,
} from './icons.js';
import { useWorkflows } from '../hooks/use-workflows.js';
import { GO_KEYS, type NavTarget } from '../app/shortcuts.js';
import { toggleView, useView } from '../app/view.js';
import { DIALOG_BACKDROP, dialogPopup } from './dialog-frame.js';

/** The palette's groups, in the order the app preview draws them (D-3217). */
export type CommandGroup = 'Pages' | 'Workflows' | 'Runs' | 'Actions';

/** One thing the palette can do: open a page, or run a console action. */
export interface Command {
  readonly id: string;
  /** What the row opens or does, named by the thing: "Runs", not "Go to Runs" (D-3217). */
  readonly label: string;
  /** Shown at the row's end: the shortcut that does the same. */
  readonly hint: string;
  readonly group: CommandGroup;
  readonly icon?: LucideIcon;
  /** Words a search also matches that the label doesn't show. */
  readonly keywords?: string;
  readonly run: { kind: 'href'; href: string } | { kind: 'view' } | { kind: 'help' };
}

// Typed by people used to the old "Go to" labels; they still find the page.
const PAGE_WORDS = 'go to';

/** The palette's commands, nav pages first, in the nav's order (REQ-254). */
export function commandsFor(nav: readonly NavTarget[], view: 'simple' | 'developer'): Command[] {
  const pages: Command[] = nav.map((item) => {
    const key = GO_KEYS[item.label];
    return {
      id: `go:${item.href}`,
      label: item.label,
      hint: key === undefined ? '' : `G ${key.toUpperCase()}`,
      group: 'Pages',
      ...(item.icon === undefined ? {} : { icon: item.icon }),
      keywords: PAGE_WORDS,
      run: { kind: 'href', href: item.href },
    };
  });
  // Appearance is every signed-in member's own; the admin pages stay behind Settings, which
  // knows which of them this role and deployment may open.
  const appearance: Command[] = nav.some((item) => item.label === 'Settings')
    ? [
        {
          id: 'go:appearance',
          label: 'Appearance',
          hint: '',
          group: 'Pages',
          icon: PaletteIcon,
          keywords: PAGE_WORDS,
          run: { kind: 'href', href: hrefFor({ name: 'settings', page: 'appearance' }) },
        },
      ]
    : [];
  // The preview's Help page sits outside the nav; the palette and the Help menu reach it (D-3320).
  const help: Command = {
    id: 'go:help',
    label: 'Help',
    hint: '',
    group: 'Pages',
    icon: CircleQuestionMark,
    keywords: PAGE_WORDS,
    run: { kind: 'href', href: hrefFor({ name: 'help' }) },
  };
  return [
    ...pages,
    ...appearance,
    help,
    {
      id: 'view',
      label: view === 'simple' ? 'Switch to Developer view' : 'Switch to Simple view',
      hint: 'Shift D',
      group: 'Actions',
      icon: Monitor,
      run: { kind: 'view' },
    },
    {
      id: 'help',
      label: 'Show keyboard shortcuts',
      hint: '?',
      group: 'Actions',
      icon: Keyboard,
      run: { kind: 'help' },
    },
  ];
}

const wordsOf = (query: string): string[] =>
  query
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w !== '');

/** Commands whose label or keywords hold every word typed, in any order, ignoring case. */
export function filterCommands(commands: readonly Command[], query: string): Command[] {
  const words = wordsOf(query);
  return commands.filter((c) => {
    const text = `${c.label} ${c.keywords ?? ''}`.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

// A whole run id as the api issues it (`run_` and a UUID), any case; the run page says so if
// there is no such run.
const RUN_ID = /^run_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** How many workflow matches the palette shows; the Workflows page lists the rest. */
const WORKFLOW_MATCHES = 5;

/**
 * What a typed query finds beyond the commands (D-3217): workflows whose name holds every word,
 * and the run whose id was typed whole. Nothing is read until a word is typed.
 */
function useFound(query: string): {
  found: Command[];
  /** What the workflow read is doing while words are typed: the status says so. */
  workflows: 'idle' | 'loading' | 'failed' | 'ready';
} {
  const words = wordsOf(query);
  const list = useWorkflows({ enabled: words.length > 0 });
  if (words.length === 0) return { found: [], workflows: 'idle' };
  const workflows: Command[] = (list.data ?? [])
    .filter((w) => words.every((word) => w.name.toLowerCase().includes(word)))
    .slice(0, WORKFLOW_MATCHES)
    .map((w) => ({
      id: `workflow:${w.id}`,
      label: w.name,
      hint: '',
      group: 'Workflows',
      icon: Workflow,
      run: { kind: 'href', href: hrefFor({ name: 'workflow', workflowId: w.id }) },
    }));
  const id = query.trim().toLowerCase();
  const run: Command[] = RUN_ID.test(id)
    ? [
        {
          id: `run:${id}`,
          label: id,
          hint: '',
          group: 'Runs',
          icon: Play,
          run: { kind: 'href', href: hrefFor({ name: 'run', runId: id }) },
        },
      ]
    : [];
  const state =
    list.data !== undefined ? 'ready' : list.isError && !list.isFetching ? 'failed' : 'loading';
  return { found: [...workflows, ...run], workflows: state };
}

const GROUPS: readonly CommandGroup[] = ['Pages', 'Workflows', 'Runs', 'Actions'];
const KEY = 'rounded-control border border-border px-1 font-mono text-2xs';

function Palette(props: {
  searchId: string;
  nav: readonly NavTarget[];
  /** Closes the palette, then goes to `href` when one is given. */
  onDone: (href: string | null) => void;
  onHelp: () => void;
}): JSX.Element {
  const [query, setQuery] = useState('');
  // The choice is held by command, so rows arriving above it don't move it.
  const [activeId, setActiveId] = useState<string | null>(null);
  const listId = useId();
  const announce = useAnnounce();
  const presses = useRef(0);
  const view = useView();
  const { found, workflows } = useFound(query);
  const matched = [...filterCommands(commandsFor(props.nav, view), query), ...found];
  // One list in group order, so the arrows walk the rows as drawn.
  const shown = GROUPS.flatMap((g) => matched.filter((c) => c.group === g));
  const held = shown.findIndex((c) => c.id === activeId);
  const at = shown.length === 0 ? -1 : Math.max(held, 0);
  const chosen = at >= 0 ? shown[at] : undefined;
  const optionId = (i: number) => `${listId}-opt-${String(i)}`;
  const status =
    shown.length > 0
      ? ''
      : workflows === 'loading'
        ? 'Searching workflows…'
        : workflows === 'failed'
          ? 'No command matches. Workflows could not be read.'
          : 'No command matches.';

  const run = (command: Command): void => {
    switch (command.run.kind) {
      case 'href':
        props.onDone(command.run.href);
        return;
      case 'view':
        presses.current += 1;
        announce(
          `palette-view:${String(presses.current)}`,
          toggleView() === 'simple' ? 'Simple view' : 'Developer view',
        );
        props.onDone(null);
        return;
      case 'help':
        props.onHelp();
        return;
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    // An IME's arrows and Enter pick and confirm its own text, not a command.
    if (e.nativeEvent.isComposing) return;
    // Safari ends the composition before the confirming Enter's keydown and flags it only by keyCode 229.
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- Safari's only IME signal on this keydown.
    if (e.nativeEvent.keyCode === 229) return;
    const last = shown.length - 1;
    // Home and End stay the text field's own: they move the caret.
    const move = { ArrowDown: at + 1, ArrowUp: at - 1 }[e.key];
    if (move !== undefined && last >= 0) {
      e.preventDefault();
      setActiveId(shown[Math.max(0, Math.min(last, move))]?.id ?? null);
    } else if (e.key === 'Enter' && chosen !== undefined) {
      e.preventDefault();
      run(chosen);
    }
  };

  return (
    <>
      {/* The preview draws no title; the dialog keeps it as its name (D-3217). */}
      <Dialog.Title className="sr-only">Command palette</Dialog.Title>
      <Dialog.Description className="sr-only">
        Type to filter. Up and Down to move, Enter to open, Escape to close.
      </Dialog.Description>
      <label htmlFor={props.searchId} className="sr-only">
        Command
      </label>
      <input
        id={props.searchId}
        role="combobox"
        aria-expanded={shown.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={at < 0 ? undefined : optionId(at)}
        autoComplete="off"
        spellCheck={false}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setActiveId(null);
        }}
        onKeyDown={onKeyDown}
        placeholder="Jump to a page, workflow or run id"
        className="-mx-1 border-0 border-b border-border bg-transparent px-1 pb-3 text-base text-fg"
      />
      {shown.length > 0 && (
        <div
          id={listId}
          role="listbox"
          aria-label="Commands"
          className="grid content-start gap-1 overflow-y-auto"
        >
          {GROUPS.map((group) => {
            const rows = shown.filter((c) => c.group === group);
            if (rows.length === 0) return null;
            const headId = `${listId}-group-${group}`;
            return (
              <div key={group} role="group" aria-labelledby={headId} className="grid gap-0.5">
                <div id={headId} aria-hidden="true" className="label-caps px-2 pt-1 text-fg-muted">
                  {group}
                </div>
                {rows.map((command) => {
                  const i = shown.indexOf(command);
                  const Icon = command.icon;
                  return (
                    <div
                      key={command.id}
                      // By place, not by command id: a workflow id may hold any character.
                      id={optionId(i)}
                      role="option"
                      aria-selected={i === at}
                      // Arrows move the choice past a short screen's edge; keep it in sight.
                      ref={i === at ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                      onPointerMove={() => {
                        setActiveId(command.id);
                      }}
                      onClick={() => {
                        run(command);
                      }}
                      className="flex cursor-pointer items-center gap-2.5 rounded-control px-2 py-1.5 text-sm aria-selected:bg-accent-subtle aria-selected:text-accent-text aria-selected:ring-1 aria-selected:ring-accent aria-selected:ring-inset"
                    >
                      {Icon !== undefined && <Icon {...ICON} className="shrink-0" />}
                      <span className="min-w-0 flex-1 truncate">{command.label}</span>
                      {command.hint !== '' && (
                        <>
                          <span className="sr-only">, shortcut</span>{' '}
                          <kbd className="font-mono text-2xs text-fg-muted">{command.hint}</kbd>
                        </>
                      )}
                      {command.run.kind === 'href' && (
                        <ChevronRight {...ICON} className="shrink-0 text-fg-muted" />
                      )}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
      {/* Mounted empty, so the text arriving in it is what a screen reader announces. */}
      <p role="status" className="m-0 text-sm text-fg-muted empty:hidden">
        {status}
      </p>
      <div className="-mx-1 flex items-center gap-3 border-t border-border px-1 pt-2">
        {/* The description says the same to a screen reader. */}
        <div aria-hidden="true" className="flex flex-1 flex-wrap gap-x-3 text-xs text-fg-muted">
          <span>
            <kbd className={KEY}>↑</kbd> <kbd className={KEY}>↓</kbd> move
          </span>
          <span>
            <kbd className={KEY}>Enter</kbd> open
          </span>
          <span>
            <kbd className={KEY}>Esc</kbd> close
          </span>
        </div>
        {/* Escape needs a keyboard and the backdrop has no name, so touch readers need this. */}
        <Dialog.Close className={buttonClass('secondary')}>Close</Dialog.Close>
      </div>
    </>
  );
}

function ShortcutList(props: { nav: readonly NavTarget[] }): JSX.Element {
  const goRows = props.nav.flatMap((item) => {
    const key = GO_KEYS[item.label];
    return key === undefined
      ? []
      : [{ keys: `G then ${key.toUpperCase()}`, what: `Go to ${item.label}` }];
  });
  const rows = [
    { keys: 'Ctrl K or ⌘ K', what: 'Open the command palette' },
    { keys: '?', what: 'Show these shortcuts' },
    ...goRows,
    { keys: 'J', what: 'Next row in the list' },
    { keys: 'K', what: 'Previous row in the list' },
    { keys: 'Shift D', what: 'Switch Simple and Developer view' },
    { keys: 'Esc', what: 'Close a dialog' },
  ];
  // Coming from the palette, its focused search unmounts and some browsers then leave focus on
  // the body, since no focusout fires for the dialog to catch.
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus();
  }, []);
  return (
    <>
      <Dialog.Title className="m-0 text-base">Keyboard shortcuts</Dialog.Title>
      <Dialog.Description className="m-0 text-sm text-fg-muted">
        Single-letter shortcuts do nothing while you type in a field.
      </Dialog.Description>
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 overflow-y-auto text-sm">
        {rows.map((row) => (
          <div key={row.keys} className="contents">
            <dt>
              <kbd className="font-mono text-xs">{row.keys}</kbd>
            </dt>
            <dd className="m-0">{row.what}</dd>
          </div>
        ))}
      </dl>
      <div className="flex justify-end">
        <Dialog.Close ref={close} className={buttonClass('secondary')}>
          Close
        </Dialog.Close>
      </div>
    </>
  );
}

/**
 * The palette and the shortcut list (REQ-254), on Base UI's modal Dialog: focus stays inside
 * while open, Escape or a click outside closes it, and focus goes back where it was unless the
 * palette moved to another page, where the page places it.
 */
export function ShortcutDialogs(props: {
  open: OpenDialog;
  nav: readonly NavTarget[];
  goTo: (href: string) => void;
  onOpenChange: (open: OpenDialog) => void;
  /** Where focus goes on close when the opener is gone (a menu item that has unmounted). */
  returnTo?: HTMLElement | null;
}): JSX.Element {
  // The page picked, gone to only as the popup lets go of focus, so the move isn't fought by
  // the focus trap; the jump itself then places focus, on the new page or back where it was.
  const pending = useRef<string | null>(null);
  const searchId = useId();
  const { open, onOpenChange } = props;
  return (
    <Dialog.Root
      open={open !== null}
      onOpenChange={(next) => {
        if (!next) onOpenChange(null);
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className={DIALOG_BACKDROP} />
        <Dialog.Popup
          initialFocus={() => (open === 'palette' ? document.getElementById(searchId) : true)}
          finalFocus={() => {
            const href = pending.current;
            pending.current = null;
            if (href === null) return props.returnTo ?? true;
            props.goTo(href);
            return false;
          }}
          className={dialogPopup({ width: 'lg', at: 'top' })}
        >
          {open === 'palette' && (
            <Palette
              searchId={searchId}
              nav={props.nav}
              onDone={(href) => {
                pending.current = href;
                onOpenChange(null);
              }}
              onHelp={() => {
                onOpenChange('help');
              }}
            />
          )}
          {open === 'help' && <ShortcutList nav={props.nav} />}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
