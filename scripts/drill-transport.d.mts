export declare const DRILL_TRANSPORT_RULE: string;
export declare function isLoopbackHost(hostname: string): boolean;
export declare function drillTransportOk(url: string | URL): boolean;
export declare const LOCAL_API: string;
export declare function assertDrillTransport(url: string | URL, name: string): void;
export declare function drillApiBase(env: Readonly<Record<string, string | undefined>>): string;
