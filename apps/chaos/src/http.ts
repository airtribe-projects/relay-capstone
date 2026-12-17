import { timingSafeEqual } from 'node:crypto';
import type { ServerResponse } from 'node:http';

export function send(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(JSON.stringify(body));
}

/** Constant-time check of `Authorization: Bearer <token>`. */
export function bearerMatches(header: string | undefined, token: string): boolean {
  const given = Buffer.from(header?.startsWith('Bearer ') === true ? header.slice(7) : '');
  const want = Buffer.from(token);
  return given.length === want.length && timingSafeEqual(given, want);
}

/** The request target's path, or null when it is not a URL (such as `//[`), which is a 400. */
export function requestPath(url: string | undefined): string | null {
  const target = url ?? '/';
  return URL.canParse(target, 'http://chaos') ? new URL(target, 'http://chaos').pathname : null;
}
