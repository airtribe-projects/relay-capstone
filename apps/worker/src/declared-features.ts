import { extensionStepFeatures, recoveryCeilingFeature } from '@relay/engine';

/**
 * What a worker declares (REQ-223b, D-313): a feature only when its code is configured, so a
 * worker with the store off never claims a run that pinned secrets, and the api's start guard
 * sees which workers enforce limits (REQ-234). Every worker's claim honours the priority credit,
 * so `priority_credit` is always declared (REQ-265). Every worker can read failure routing
 * snapshots, so it also declares `failure_routing` (REQ-238), and every worker's ai executor
 * applies the input guard, so it declares `ai_input_guard` (REQ-499).
 */
export function declaredFeatures(on: {
  readonly secrets: boolean;
  readonly connections?: boolean;
  /** A worker that calls the gateway can send an ai step to its route (REQ-416). */
  readonly aiRoutes?: boolean;
  /** A worker that calls the gateway can ask its exact-match cache (REQ-422). */
  readonly aiCache?: boolean;
  /** RELAY_MCP_CLIENT: this worker sends agent MCP tool calls (REQ-470). */
  readonly mcp?: boolean;
  readonly enforceLimits: boolean;
  /** RELAY_RETRY_POLICIES: the worker reads each run's pinned node retry policy (REQ-584). */
  readonly retryPolicies?: boolean;
  /** RELAY_CONCURRENCY_KEYS: this worker claims with the keyed claim (REQ-264). */
  readonly concurrencyKeys?: boolean;
  /** RELAY_THROTTLE_KEYS: this worker's keyed claim counts throttled starts (REQ-266). */
  readonly throttleKeys?: boolean;
  readonly recoveryStepCeiling?: number;
  /** The node types this worker's extension catalog lists; each adds its step feature (D-1222, D-1193). */
  readonly extensionNodeTypes?: readonly string[];
}): string[] {
  return [
    // Every worker with the store from REQ-384 on sends a tenant's bound secret.
    ...(on.secrets ? (['secret_refs', 'secret_bindings'] as const) : []),
    // The connection resolver gets oauth2 tokens from REQ-466 on, consent grants from part two,
    // and opens org pins from REQ-460 part four.
    ...(on.connections === true
      ? ([
          'connection_refs',
          'oauth2_connections',
          'oauth2_consent',
          'org_connection_refs',
        ] as const)
      : []),
    ...(on.connections === true && on.mcp === true ? (['mcp_tools'] as const) : []),
    ...(on.enforceLimits ? (['enforced_limits'] as const) : []),
    ...(on.aiRoutes === true ? (['ai_routes'] as const) : []),
    ...(on.aiCache === true ? (['ai_cache'] as const) : []),
    ...(on.retryPolicies === true ? (['retry_policies'] as const) : []),
    // Only the keyed claim honours a key's limit, so only a worker using it may take keyed runs.
    ...(on.concurrencyKeys === true ? (['concurrency_keys'] as const) : []),
    // The keyed claim admits a throttled job only when counting is on, so it needs both.
    ...(on.concurrencyKeys === true && on.throttleKeys === true
      ? (['throttle_keys'] as const)
      : []),
    'priority_credit',
    'failure_routing',
    'ai_input_guard',
    'ai_input_guard_approval',
    // Every worker from REQ-465 on reads http_request's query, response and caps.
    'http_request_params',
    ...(on.recoveryStepCeiling === undefined
      ? []
      : ['failed_run_recovery', recoveryCeilingFeature(on.recoveryStepCeiling)]),
    ...extensionStepFeatures(on.extensionNodeTypes ?? []),
    // Every worker that runs send_email from REQ-463 on sends its html and attachments.
    ...(on.extensionNodeTypes?.includes('send_email') === true ? ['send_email_rich'] : []),
  ];
}
