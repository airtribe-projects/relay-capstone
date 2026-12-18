import type { Target } from './aliases.js';

/** The wire format a connection's provider speaks, from the operator's allowlist (REQ-413). */
export type ProviderApi = 'openai' | 'anthropic';

/** The request body as validated, minus `model`, which each target sets for itself. */
export type ChatBody = Readonly<Record<string, unknown>>;

export interface UpstreamCall {
  readonly target: Target;
  readonly body: ChatBody;
  readonly timeoutMs: number;
}

// prism.requests keeps token counts in integer columns: a larger count would fail the log write.
const MAX_TOKEN_COUNT = 2_147_483_647;

/** A provider's token count, or undefined unless it is whole, non-negative and loggable. */
export function tokenCount(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_TOKEN_COUNT
    ? v
    : undefined;
}

export type UpstreamFailure = 'rate_limited' | 'unavailable' | 'timeout' | 'rejected';

export type UpstreamResult =
  | {
      readonly kind: 'ok';
      readonly body: Readonly<Record<string, unknown>>;
      /** Undefined when the provider sent no usable token counts. */
      readonly usage: { readonly prompt: number; readonly completion: number } | undefined;
    }
  | {
      readonly kind: 'failed';
      readonly failure: UpstreamFailure;
      readonly status: number;
      readonly message: string;
      /** Refused here before any call, so it says nothing about the provider (REQ-421). */
      readonly local?: true;
    };
