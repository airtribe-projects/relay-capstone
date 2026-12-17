import type { JSX } from 'react';
import { openPalette, openShortcutHelp } from '../app/shortcut-help.js';
import { useView } from '../app/view.js';
import { Check, Clock, ICON } from '../components/icons.js';
import { PageHeader } from '../components/page-header.js';
import { Panel, PANEL_LIST } from '../components/panel.js';
import { GLOSSARY } from '../copy/copy.js';
import { GETTING_STARTED_ITEMS } from '../getting-started/checklist.js';
import { useGettingStarted } from '../hooks/use-getting-started.js';
import { GETTING_STARTED_COPY } from './getting-started-panel.js';

const KBD =
  'justify-self-start rounded-control border border-b-2 border-border bg-subtle px-1 font-mono text-[11px] text-fg-muted';
const TILE = 'grid content-start gap-1.5 px-4 py-3 text-left text-sm text-fg-muted';

/**
 * The preview's Help page (D-3320): the getting-started list with its tally, the glossary, and a
 * row of the shortcuts people reach for. Everything here also lives where it is used (the
 * overview's list, the concept "?" buttons, the shortcut dialog); this page gathers it in one place.
 */
export function HelpPage(): JSX.Element {
  return (
    <section aria-labelledby="help-title" className="grid content-start gap-4">
      <PageHeader titleId="help-title" eyebrow="Help" title="Getting started and glossary" />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
        <GettingStarted />
        <Glossary />
      </div>
      <Shortcuts />
    </section>
  );
}

function GettingStarted(): JSX.Element {
  const { items, done, total } = useGettingStarted();
  return (
    <Panel
      titleId="help-getting-started-title"
      title="Getting started"
      flush
      actions={
        <span className="font-mono text-xs text-fg-muted">{`${String(done)} of ${String(total)} done`}</span>
      }
    >
      <ol className={PANEL_LIST}>
        {GETTING_STARTED_ITEMS.map((id) => {
          const state = items[id];
          const copy = GETTING_STARTED_COPY[id];
          const isDone = state === 'done';
          return (
            <li
              key={id}
              data-state={state}
              className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3 px-4 py-3"
            >
              <span
                aria-hidden="true"
                className={`grid size-7 place-items-center rounded-control ${
                  isDone ? 'bg-success-subtle text-success-text' : 'bg-subtle text-fg-muted'
                }`}
              >
                {isDone ? <Check {...ICON} size={14} /> : <Clock {...ICON} size={14} />}
              </span>
              <span className="grid gap-0.5">
                <a
                  href={copy.href}
                  // Struck through as the preview's done items; no underline rule here, since
                  // one would replace the strike (both set text-decoration-line).
                  className={
                    isDone
                      ? 'text-fg-muted line-through hover:text-fg'
                      : 'text-fg no-underline hover:underline'
                  }
                >
                  <span className="visually-hidden">
                    {state === 'done' ? 'Done: ' : state === 'todo' ? 'To do: ' : 'Checking: '}
                  </span>
                  {copy.label}
                </a>
                {!isDone && <span className="text-xs text-fg-muted">{copy.hint}</span>}
              </span>
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}

function Glossary(): JSX.Element {
  const developer = useView() === 'developer';
  return (
    <Panel titleId="help-glossary-title" title="Glossary">
      <dl className="m-0 grid gap-x-4 gap-y-2.5 text-sm min-[360px]:grid-cols-[8rem_minmax(0,1fr)]">
        {GLOSSARY.map((entry) => (
          <div key={entry.term} className="contents">
            <dt className="font-medium text-fg">
              {entry.term}
              {developer && entry.developer !== undefined && (
                <code className="block font-mono text-xs font-normal text-fg-muted">
                  {entry.developer}
                </code>
              )}
            </dt>
            <dd className="m-0 text-fg-muted">{entry.plain}</dd>
          </div>
        ))}
      </dl>
    </Panel>
  );
}

/** The preview's four tiles; the first two open the shortcut list and the palette. */
function Shortcuts(): JSX.Element {
  return (
    <section
      aria-labelledby="help-shortcuts-title"
      className="grid min-w-0 rounded-control border border-border bg-surface sm:grid-cols-4 sm:divide-x max-sm:divide-y divide-border"
    >
      <h2 id="help-shortcuts-title" className="sr-only">
        Shortcuts
      </h2>
      <button
        type="button"
        className={`${TILE} cursor-pointer border-0 bg-transparent font-sans hover:bg-hover`}
        onClick={(e) => {
          openShortcutHelp(e.currentTarget);
        }}
      >
        <kbd className={KBD}>?</kbd> All shortcuts
      </button>
      <button
        type="button"
        className={`${TILE} cursor-pointer border-0 bg-transparent font-sans hover:bg-hover`}
        onClick={(e) => {
          openPalette(e.currentTarget);
        }}
      >
        <kbd className={KBD}>Ctrl K</kbd> Search and jump
      </button>
      <p className={`${TILE} m-0`}>
        <kbd className={KBD}>G R</kbd> Go to runs
      </p>
      <p className={`${TILE} m-0`}>
        <kbd className={KBD}>J / K</kbd> Next and previous row
      </p>
    </section>
  );
}
