import { createContext, type ReactNode } from 'react';

/**
 * What a full-bleed page (the builder) shows of the shell, which draws no top bar there (D-3207):
 * the environment, the live pause and who is signed in, for the page's own overflow menu. Null
 * on every other page and outside the shell.
 */
export interface ShellChrome {
  readonly environment: ReactNode;
  readonly user: ReactNode;
}

export const ShellChromeContext = createContext<ShellChrome | null>(null);
