/**
 * V-13: cross-site request forgery, for the cookie-authenticated routes that are ours.
 *
 * better-auth checks Origin on /api/auth/*. /sync/* and /api/powersync/* had the session
 * cookie's SameSite=Lax and nothing else, and a body is read as JSON whatever it says it
 * is: a page on a sibling subdomain (the same SITE, so Lax lets the cookie through) could
 * send a plain-text form to /sync/import without so much as a preflight.
 *
 * Native clients send no Origin and no Sec-Fetch-Site, and pass: neither can a page leave
 * out, so their absence means the request was not made by one.
 */
import type { MiddlewareHandler } from 'hono';

export function csrfGuard(isAllowed: (origin: string) => boolean): MiddlewareHandler {
  return async (c, next) => {
    const origin = c.req.header('origin');
    if (origin !== undefined && !isAllowed(origin)) {
      return c.json({ error: 'E_ORIGIN', message: 'this origin is not allowed' }, 403);
    }
    // A trusted origin may well be another site (the desktop app's is), and is known by name.
    if (origin === undefined && c.req.header('sec-fetch-site') === 'cross-site') {
      return c.json({ error: 'E_ORIGIN', message: 'cross-site requests are not allowed' }, 403);
    }
    // POST is the one method that changes something and that a form can send. Any other is
    // asked for in advance (a preflight), which CORS only grants an allowed origin.
    if (c.req.method === 'POST' && !/^application\/json\s*(;|$)/i.test(c.req.header('content-type') ?? '')) {
      return c.json({ error: 'E_CONTENT_TYPE', message: 'send application/json' }, 415);
    }
    return next();
  };
}
