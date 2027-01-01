/**
 * Better Auth (§4, §13): email+password, drizzle adapter over the auth tables
 * in @prisms/db. Ids are forced to UUIDs so better-auth's user.id is always a
 * valid value for the domain tables' `user_id uuid` columns and for the
 * PowerSync JWT `sub` claim.
 */
import { randomUUID } from 'node:crypto';

import { authSchema } from '@prisms/db';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { createAuthMiddleware } from 'better-auth/api';
import { twoFactor } from 'better-auth/plugins/two-factor';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';

import { revokeAllTokens } from './mcp/tokens';
import { errorSummary } from './storable';

export interface AuthConfig {
  baseUrl: string;
  secret: string;
  /** Extra origins allowed for cookie-bearing requests (the baseUrl origin is always trusted). */
  trustedOrigins?: string[];
  /** Whether an origin that is not listed may be trusted all the same (local-dev.ts). */
  alsoTrusts?: (origin: string) => boolean;
  /**
   * SEC-2/F10: refuse new self-service registrations. A self-hosted family
   * deployment provisions its handful of accounts once; leaving sign-up open on
   * an internet-reachable origin lets anyone create accounts (each seeding rows
   * and PowerSync buckets on a small single node).
   */
  disableSignUp?: boolean;
  /** SEC-2/F10: minimum password length (better-auth's own default is 8). */
  minPasswordLength?: number;
  /** V-12: a proxy in front overwrites TRUSTED_CLIENT_IP_HEADER; without one, a client could write it. */
  trustProxy?: boolean;
}

/**
 * SEC-2/F1: the header carrying the client IP that better-auth keys its
 * brute-force limiter on.
 *
 * better-auth defaults to `x-forwarded-for` and reads element 0 of the list,
 * which the client can set. nginx now OVERWRITES both X-Real-IP and
 * X-Forwarded-For with the observed peer address (infra/nginx/web.conf), so
 * either is trustworthy behind the supported topology; pinning the single-valued
 * X-Real-IP removes the list-parsing question entirely.
 *
 * NOTE: better-auth SKIPS rate limiting altogether when it cannot resolve an IP
 * (`if (!ip) return null` in dist/api/rate-limiter/index.mjs) — it fails OPEN.
 * That is why this is defence in depth only; the fail-CLOSED limiter in
 * auth-throttle.ts is the control we actually rely on.
 */
export const TRUSTED_CLIENT_IP_HEADER = 'x-real-ip';

export function createAuth(db: PostgresJsDatabase, config: AuthConfig) {
  return betterAuth({
    appName: 'Prisms',
    baseURL: config.baseUrl,
    secret: config.secret,
    logger: {
      // Better Auth passes the error itself along, and a failed query's says all that was in
      // it: an email address, the hash of a password
      log: (level, message, ...more) => {
        const cause = more.find((m) => m instanceof Error);
        if (level === 'error' || level === 'warn') console[level](JSON.stringify({ msg: 'auth', level, text: /^Failed query/i.test(message) ? 'a query failed' : message.slice(0, 300), ...(cause !== undefined && { error: errorSummary(cause) }) }));
      },
    },
    trustedOrigins: (request) => {
      const origin = request?.headers.get('origin');
      return [...(config.trustedOrigins ?? []), ...(origin && config.alsoTrusts?.(origin) ? [origin] : [])];
    },
    database: drizzleAdapter(db, { provider: 'pg', schema: authSchema }),
    emailAndPassword: {
      enabled: true,
      // SEC-2/F10: opt-in lockdown for a provisioned deployment (PRISMS_DISABLE_SIGNUP=1).
      disableSignUp: config.disableSignUp ?? false,
      // SEC-2/F10: better-auth's default floor is 8 with no complexity rule. On a
      // box where the sign-in throttle is the only other barrier, 8 is thin.
      minPasswordLength: config.minPasswordLength ?? 12,
      // Whoever resets a password may do it because somebody else knows the old one.
      revokeSessionsOnPasswordReset: true,
      onPasswordReset: async ({ user }) => {
        await revokeAllTokens(db, user.id);
      },
    },
    // Two-step sign-in, for who turns it on (Settings › Account). Ten wrong codes in a row,
    // over however many tries at signing in, lock an account's second step for 15 minutes:
    // the plugin's own default, and what makes six digits enough.
    plugins: [twoFactor({ issuer: 'Prisms' })],
    hooks: {
      // The same for changing one. Better Auth ends the other sessions only when asked to,
      // and an app that forgets to ask must not leave a thief signed in.
      before: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== '/change-password') return;
        return { context: { body: { ...(ctx.body as object), revokeOtherSessions: true } } };
      }),
      // Also revoke long-lived MCP tokens on password change so compromised access ends immediately.
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path !== '/change-password') return;
        const returned = ctx.context.returned;
        if (!returned || returned instanceof Error || typeof returned !== 'object' || !('user' in returned)) return;
        const userId = ctx.context.session?.user?.id;
        if (userId) await revokeAllTokens(db, userId);
      }),
    },
    // S4-F5: rate-limit the auth endpoints (brute-force bound on sign-in/up). Made
    // explicit rather than relying on better-auth's implicit default; ON in
    // production, OFF in test so the suite's rapid sign-ins don't hit 429. The
    // in-memory store is fine for v1's single node (§13).
    rateLimit: {
      enabled: process.env.NODE_ENV === 'production',
      window: 60,
      max: 100,
    },
    advanced: {
      database: {
        generateId: () => randomUUID(),
      },
      // SEC-2/F1: read the client IP from the proxy-set header only — never from
      // a client-suppliable X-Forwarded-For list (see TRUSTED_CLIENT_IP_HEADER).
      ipAddress: {
        ipAddressHeaders: config.trustProxy ? [TRUSTED_CLIENT_IP_HEADER] : [],
      },
      // better-auth silently skips its CSRF origin check when it detects a
      // test environment; pin it on so vitest exercises exactly the
      // production behavior (§13) and the suite can assert the 403s.
      disableOriginCheck: false,
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
