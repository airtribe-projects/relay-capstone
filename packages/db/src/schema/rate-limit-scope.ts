/** The counters `rate_limit_buckets` keeps; its check constraint lists the same set (0232). */
export type RateLimitScope =
  | 'hook_ip'
  | 'hook_workflow'
  | 'api_key'
  | 'session'
  | 'org'
  | 'signup_ip'
  | 'signup_net'
  | 'login_ip';
