export declare const REQUIRED_DRILLS: readonly string[];
export declare function unreleased(changelog: string): string;
export declare function section(changelog: string, name: string): string;
export interface GateCheck {
  readonly ok: boolean;
  readonly problems: readonly string[];
  readonly drills: readonly string[];
}
export declare function checkGateLog(log: string): GateCheck;
export declare function releaseNotes(input: {
  readonly changelog: string;
  readonly gateLog: string;
  readonly commit: string;
  readonly version?: string;
}): { readonly ok: boolean; readonly problems: readonly string[]; readonly text: string };
