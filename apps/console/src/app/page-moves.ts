const moved = new WeakSet<object>();

/** Called by the router on the first move to another page; one router per console mount. */
export function markMoved(router: object): void {
  moved.add(router);
}

/**
 * Whether this console has moved to another page since it loaded (D-3213). Back and Forward
 * count; the first page, and query-only changes such as the workspace pin, do not.
 */
export function hasMovedInConsole(router: object): boolean {
  return moved.has(router);
}
