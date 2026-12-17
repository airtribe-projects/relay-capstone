export declare const README_PAGES: Record<string, readonly string[]>;
export declare const DOC_PAGES: Record<string, string>;
export declare const SAD_MAP: Record<number, string>;
export declare const README_ONLY: readonly string[];
export declare const NOT_PRODUCT: RegExp;
export declare function stripRequirements(text: string): string;
export declare function productVoiceProblems(pages: Map<string, string>): string[];
export declare function slug(heading: string): string;
export declare function sections(text: string): Map<string, string>;
export declare function movedAnchors(text: string): Map<string, string>;
export declare function rewriteLinks(
  text: string,
  docPath: string,
  repo: string,
  moved?: Map<string, Map<string, string>>,
): string;
export declare function sadMap(sad: string, repo: string): string;
export declare function buildWiki(root: string, repo?: string): Map<string, string>;
export declare function diffWiki(
  pages: Map<string, string>,
  wikiDir: string,
): { changed: string[]; extra: string[] };
