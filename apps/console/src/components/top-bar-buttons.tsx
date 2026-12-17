import { useEffect, useState, type JSX } from 'react';
import { readPreference, savePreference, subscribePreferences } from '../app/settings.js';
import { buttonClass } from './button.js';
import { Bell, ICON, Moon, Sun } from './icons.js';

/** The app preview's top bar icon button: ghost, 32 px square (D-3191). */
export const TOP_ICON_BUTTON = buttonClass(
  'ghost',
  'relative size-8 px-0! text-fg-muted hover:text-fg',
);

/** The account button in the top bar: the avatar square alone, as in the app preview (D-3191). */
export const ACCOUNT_BUTTON =
  'inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-control border border-transparent bg-transparent p-0 hover:bg-hover';

const DARK_QUERY = '(prefers-color-scheme: dark)';

function systemDark(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia(DARK_QUERY).matches;
}

/** Whether the page draws dark now: the saved choice, else the system's. */
export function drawsDark(theme: string, system: boolean): boolean {
  if (theme === 'dark') return true;
  if (theme === 'light') return false;
  return system;
}

/**
 * The preview's sun or moon button: flips the page between light and dark through the same
 * stored preference as Appearance, which keeps the full choice, system included (D-3191).
 */
export function ThemeButton(): JSX.Element {
  const [theme, setTheme] = useState(
    () => document.documentElement.dataset['theme'] ?? readPreference('theme'),
  );
  const [system, setSystem] = useState(systemDark);
  useEffect(() => {
    const unsubscribe = subscribePreferences((name) => {
      if (name === 'theme') setTheme(document.documentElement.dataset['theme'] ?? 'system');
    });
    if (typeof window.matchMedia !== 'function') return unsubscribe;
    const media = window.matchMedia(DARK_QUERY);
    const onChange = (): void => {
      setSystem(media.matches);
    };
    media.addEventListener('change', onChange);
    return () => {
      unsubscribe();
      media.removeEventListener('change', onChange);
    };
  }, []);
  const dark = drawsDark(theme, system);
  const Icon = dark ? Sun : Moon;
  return (
    <button
      type="button"
      data-theme-button=""
      className={TOP_ICON_BUTTON}
      aria-label={dark ? 'Switch to light theme' : 'Switch to dark theme'}
      title={dark ? 'Light theme' : 'Dark theme'}
      onClick={() => {
        savePreference('theme', dark ? 'light' : 'dark');
      }}
    >
      <Icon {...ICON} size={16} aria-hidden="true" />
    </button>
  );
}

/**
 * The preview's bell: a link to Approvals with how many wait, from the sidebar count's own read
 * (D-3130), so it asks nothing new. No count shows at 0 (D-3191).
 */
export function ApprovalsBell(props: { href: string; count: string | null }): JSX.Element {
  // A null count is also "not read yet" or "read failed", so it claims nothing.
  const waiting = props.count === null ? '' : `, ${props.count} waiting`;
  return (
    <a href={props.href} data-approvals-bell="" className={TOP_ICON_BUTTON}>
      <Bell {...ICON} size={16} aria-hidden="true" />
      <span className="sr-only">{`Approvals${waiting}`}</span>
      {props.count !== null && (
        <span
          aria-hidden="true"
          className="absolute -top-0.5 -right-0.5 min-w-3.5 rounded-control bg-accent px-0.75 text-center font-mono text-2xs leading-3.5 font-semibold text-on-primary"
        >
          {props.count}
        </span>
      )}
    </a>
  );
}
