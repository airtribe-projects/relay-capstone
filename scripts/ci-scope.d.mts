export declare const FULL_PATHS: readonly RegExp[];
export interface Workspace {
  readonly dir: string;
  readonly name: string;
  readonly project: string;
  readonly deps: readonly string[];
}
export declare function readWorkspaces(root?: string): Workspace[];
export declare function affected(
  files: readonly string[],
  workspaces: readonly Workspace[],
): string[];
export declare function scope(
  files: readonly string[],
  workspaces: readonly Workspace[],
): { full: boolean; projects: string[]; browser: boolean; reason: string };
