/**
 * Hono app factory (§13, S10). Routes:
 * - GET  /health                 liveness
 * - *    /api/auth/*             Better Auth (email+password sessions)
 * - GET  /api/powersync/token    short-lived JWT for PowerSync
 * - GET  /.well-known/jwks.json  the public key PowerSync checks them with (EdDSA only)
 * - POST /sync/upload            command dispatcher (settings.update, s10)
 * - POST /api/weather            the forecast of some places, hour by hour
 * - POST /api/places             places by that name
 * - POST /api/places/here        the town and timezone of a spot
 * - *    /api/mcp                Model Context Protocol, for AI assistants (bearer token)
 * - *    /api/mcp/tokens         the user's MCP tokens (session)
 *
 * Returned as a factory so tests run the app in-process via app.request()
 * against a throwaway database.
 */
import { drizzle } from 'drizzle-orm/postgres-js';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';

import { createAuth, type Auth } from './auth';
import { clientAddress, createAuthThrottle, socketAddress, type TrustProxy } from './auth-throttle';
import { csrfGuard } from './csrf';
import { createDispatcher, type BackstopJob } from './dispatcher';
import type { PowersyncJwtConfig } from './env';
import { runAggregatesRecompute } from './jobs/aggregates-recompute';
import { runBackupSnapshot } from './jobs/backup-snapshot';
import { systemClock } from './jobs/clock';
import { runImportRestore } from './jobs/import-restore';
import { runImportValidate } from './jobs/import-validate';
import { runJournalExport, runPeriodNotesExport } from './jobs/journal-export';
import { isLoopbackUrl, LOCAL_DEV_LIMITS, scriptNeedsOrigin } from './local-dev';
import { createMcp } from './mcp/server';
import { createToken, createTokenSchema, listTokens, MAX_MCP_TOKENS, revokeToken, verifyBearer } from './mcp/tokens';
import { createPgClient } from './pg-client';
import { createTokenSigner } from './powersync-token';
import { createRateLimiter } from './rate-limit';
import { requestLog } from './request-log';
import { errorSummary, isUnstorable } from './storable';
import { createWeather, placeSearchSchema, spotSchema, weatherRequestSchema, type WeatherService } from './weather';

export interface AppOptions {
  databaseUrl: string;
  baseUrl?: string;
  betterAuthSecret: string;
  /** Cross-origin clients allowed to use cookie auth (CSRF + CORS, §13). */
  trustedOrigins?: string[];
  powersync: PowersyncJwtConfig;
  rateLimit: { limit: number; windowMs: number };
  /** SEC-2/F1: credential-endpoint throttle (per client IP, and three times that per account). Defaults to 10/min. */
  authRateLimit?: { limit: number; windowMs: number; exemptThisComputer?: boolean };
  /** Developing on this computer: higher ceilings, and any of its ports as origin (local-dev.ts). Default false. */
  localDev?: boolean;
  /** V-12: whether a proxy in front states the client's address. Default false: the connection's own is used. */
  trustProxy?: TrustProxy;
  /** SEC-2/F10: refuse new self-service registrations. */
  disableSignUp?: boolean;
  /** SEC-2/F10: minimum password length (default 12). */
  minPasswordLength?: number;
  /** Fire automation.backstop on completions/creations (§9.4); wired to pg-boss in main.ts. */
  enqueueBackstop?: (job: BackstopJob) => void;
  /** Where the forecast comes from; the tests give their own, so that they never go online. */
  weather?: WeatherService;
  /** Disable request logging (tests). */
  quiet?: boolean;
}

type AppEnv = { Variables: { userId: string } };

export interface PrismsServer {
  app: Hono<AppEnv>;
  auth: Auth;
  close(): Promise<void>;
}

export function createApp(options: AppOptions): PrismsServer {
  const client = createPgClient(options.databaseUrl, { max: 10, onnotice: () => undefined });
  const db = drizzle(client);
  const baseUrl = options.baseUrl ?? 'http://localhost:3001';
  const trustedOrigins = options.trustedOrigins ?? [];
  const localDev = options.localDev ?? false;
  const isLocalOrigin = (origin: string): boolean => localDev && isLoopbackUrl(origin);
  const auth = createAuth(db, {
    baseUrl,
    secret: options.betterAuthSecret,
    trustedOrigins,
    alsoTrusts: isLocalOrigin,
    disableSignUp: options.disableSignUp,
    minPasswordLength: options.minPasswordLength,
    trustProxy: (options.trustProxy ?? false) !== false,
  });
  const limiter = createRateLimiter(options.rateLimit);
  const dispatcher = createDispatcher(db, limiter, { enqueueBackstop: options.enqueueBackstop });
  const tokens = createTokenSigner(options.powersync);

  // S4-F5: a dedicated limiter for the heavy/sensitive per-user endpoints (token
  // mint, export snapshot, import restore), separate from the command limiter. A
  // modest per-user-per-minute ceiling — abuse-bounding, not a UX limit.
  const endpointLimiter = createRateLimiter({ limit: localDev ? LOCAL_DEV_LIMITS.endpoints : 30, windowMs: 60_000 });
  const rateGate = (c: Context<AppEnv>, key: string): Response | null => {
    const r = endpointLimiter.consume(key);
    if (r.allowed) return null;
    c.header('Retry-After', String(r.retryAfterSeconds));
    return c.json({ error: 'E_RATE_LIMITED', retry_after_seconds: r.retryAfterSeconds }, 429);
  };

  const requireSession: MiddlewareHandler<AppEnv> = async (c, next) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) {
      return c.json({ error: 'E_UNAUTHENTICATED', message: 'sign in first' }, 401);
    }
    c.set('userId', session.user.id);
    await next();
  };

  const app = new Hono<AppEnv>();
  if (!options.quiet) app.use('*', requestLog());
  // Hono's own way is to print the error, and a failed query's is everything that was in it.
  app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse();
    if (isUnstorable(error)) return c.json({ error: 'E_PARSE', message: 'there is a character in there that cannot be stored' }, 400);
    console.error(JSON.stringify({ msg: 'request failed', method: c.req.method, path: c.req.path, error: errorSummary(error) }));
    return c.json({ error: 'E_INTERNAL', message: 'something went wrong on the server' }, 500);
  });

  // CORS for browser clients on other origins (e.g. the Vite dev server);
  // same allow-list better-auth uses for its CSRF origin check. Untrusted
  // origins get no CORS headers, so their scripted responses stay opaque.
  const allowedOrigins = new Set([new URL(baseUrl).origin, ...trustedOrigins]);
  const isAllowedOrigin = (origin: string): boolean => allowedOrigins.has(origin) || isLocalOrigin(origin);
  const corsMiddleware = cors({
    origin: (origin) => (isAllowedOrigin(origin) ? origin : undefined),
    credentials: true,
    maxAge: 600,
  });
  app.use('/api/*', corsMiddleware);
  app.use('/sync/*', corsMiddleware);

  // V-14: tokens, sessions and whole exports: nothing on the way, and no browser's disk, keeps a copy.
  const noStore: MiddlewareHandler = async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store, private');
    c.header('Pragma', 'no-cache');
  };
  app.use('/api/*', noStore);
  app.use('/sync/*', noStore);

  const csrf = csrfGuard(isAllowedOrigin);
  app.use('/api/powersync/*', csrf);
  app.use('/sync/*', csrf);
  // (not /api/mcp itself: it reads no cookie, only a token in a header no page can make a browser send)
  app.use('/api/mcp/tokens', csrf);
  app.use('/api/mcp/tokens/*', csrf);
  app.use('/api/weather', csrf);
  app.use('/api/places', csrf);
  app.use('/api/places/*', csrf);

  app.get('/health', (c) => c.json({ status: 'ok', service: 'prisms-api' }));

  // SEC-2/F1, V-12: how often a password may be tried (auth-throttle.ts). Its body is an
  // email and a password or two; the throttle reads it, so it is bounded first.
  app.use(
    '/api/auth/*',
    bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: 'E_TOO_LARGE', message: 'request body exceeds 64 KB' }, 413) }),
    createAuthThrottle({
      ...(options.authRateLimit ?? { limit: 10, windowMs: 60_000 }),
      trustProxy: options.trustProxy ?? false,
      sessionUserId: async (headers) => (await auth.api.getSession({ headers }))?.user.id ?? null,
      warn: options.quiet ? undefined : (line) => console.warn(line),
    }),
  );

  app.on(['GET', 'POST'], '/api/auth/*', (c) => {
    if (!localDev || !scriptNeedsOrigin(socketAddress(c), (name) => c.req.header(name))) return auth.handler(c.req.raw);
    const headers = new Headers(c.req.raw.headers);
    headers.set('origin', new URL(baseUrl).origin);
    return auth.handler(new Request(c.req.raw, { headers }));
  });

  // V-19: public keys only, for the sync service (powersync-token.ts).
  if (tokens.jwks !== null) app.get('/.well-known/jwks.json', (c) => c.json(tokens.jwks));

  // Better Auth session → short-lived JWT consumable by PowerSync (§13); sub is the
  // user id that sync rules scope buckets to (request.user_id(), §7.3).
  app.get('/api/powersync/token', requireSession, async (c) => {
    const limited = rateGate(c, `${c.get('userId')}:ps-token`);
    if (limited) return limited;
    const expiresAtSeconds =
      Math.floor(Date.now() / 1000) + options.powersync.ttlSeconds;
    const token = await tokens.sign(c.get('userId'), expiresAtSeconds);
    return c.json({
      token,
      expires_at: new Date(expiresAtSeconds * 1000).toISOString(),
    });
  });

  // S4-F6: bound the upload body (a batch of command envelopes) at 2 MB — larger
  // than any legitimate chunked upload (R6 caps batches at 100 commands), small
  // enough to reject a memory-exhaustion attempt before parsing.
  const uploadBodyLimit = bodyLimit({
    maxSize: 2 * 1024 * 1024,
    onError: (c) => c.json({ error: 'E_TOO_LARGE', message: 'upload body exceeds 2 MB' }, 413),
  });
  app.post('/sync/upload', requireSession, uploadBodyLimit, async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'E_PARSE', message: 'body must be JSON' }, 400);
    }
    const outcome = await dispatcher.handleUpload(c.get('userId'), body);
    switch (outcome.kind) {
      case 'parse_error':
        return c.json({ error: 'E_PARSE', issues: outcome.issues }, 400);
      case 'rate_limited':
        c.header('Retry-After', String(outcome.retryAfterSeconds));
        return c.json(
          { error: 'E_RATE_LIMITED', verb: outcome.verb, retry_after_seconds: outcome.retryAfterSeconds },
          429,
        );
      case 'ok':
        return c.json({ results: outcome.results });
    }
  });

  // Portable export (§13.1): a versioned prisms-export of the user's rows-as-data
  // (secrets excluded). The client optionally passphrase-encrypts it before saving.
  app.get('/sync/export', requireSession, async (c) => {
    const limited = rateGate(c, `${c.get('userId')}:export`);
    if (limited) return limited;
    const manifest = await runBackupSnapshot(db, c.get('userId'), systemClock);
    return c.json(manifest);
  });

  // D7: source for the per-day `.md` archive — ALL of a user's live journal notes,
  // date-ordered. Server-sourced (never the local replica): under the lazy
  // journal_month stream a fresh device holds only viewed months, so a local
  // "export all" would truncate. JSON; the client packages the .md files into a zip.
  app.get('/sync/journal/export', requireSession, async (c) => {
    const limited = rateGate(c, `${c.get('userId')}:journal-export`);
    if (limited) return limited;
    const [entries, periods] = await Promise.all([runJournalExport(db, c.get('userId')), runPeriodNotesExport(db, c.get('userId'))]);
    return c.json({ entries, periods });
  });

  // Import (§13.1): `?dry_run=1` returns the validation report and writes only
  // import_warning items; otherwise the explicit import transaction RESTORES the
  // rows as data (never replays commands) and returns what it restored.
  // S4-F6: imports carry a full portable export (all of a user's rows-as-data),
  // so the ceiling is larger — 32 MB — but still bounded against exhaustion.
  const importBodyLimit = bodyLimit({
    maxSize: 32 * 1024 * 1024,
    onError: (c) => c.json({ error: 'E_TOO_LARGE', message: 'import body exceeds 32 MB' }, 413),
  });
  app.post('/sync/import', requireSession, importBodyLimit, async (c) => {
    const limited = rateGate(c, `${c.get('userId')}:import`);
    if (limited) return limited;
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: 'E_PARSE', message: 'body must be JSON' }, 400);
    }
    const userId = c.get('userId');
    if (c.req.query('dry_run') !== undefined && c.req.query('dry_run') !== '0') {
      const report = await runImportValidate(db, userId, body, systemClock);
      return c.json(report);
    }
    const result = await runImportRestore(db, userId, body, systemClock);
    if (result.ok) {
      // V-11: totals are not taken from the file. Worked out now rather than at the next
      // hourly run; the restore stands whether or not this works.
      await runAggregatesRecompute(db, userId, systemClock).catch((error: unknown) => {
        console.error(JSON.stringify({ msg: 'recompute after an import failed; the hourly run will do it', error: errorSummary(error) }));
      });
    }
    return c.json(result, result.ok ? 200 : 400);
  });

  // --- The weather on My Day (weather.ts) ----------------------------------------------
  // POST, so that where someone is going stays out of addresses and request logs.
  const weather = options.weather ?? createWeather({ onError: (error) => console.error(JSON.stringify({ msg: 'forecast not fetched', error: errorSummary(error) })) });
  const smallBody = bodyLimit({ maxSize: 4 * 1024, onError: (c) => c.json({ error: 'E_TOO_LARGE', message: 'request body exceeds 4 KB' }, 413) });
  app.post('/api/weather', requireSession, smallBody, async (c) => {
    const limited = rateGate(c, `${c.get('userId')}:weather`);
    if (limited) return limited;
    const parsed = weatherRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'E_PARSE', issues: parsed.error.issues }, 400);
    return c.json({ places: await weather.forecast(parsed.data.places) });
  });
  app.post('/api/places', requireSession, smallBody, async (c) => {
    const limited = rateGate(c, `${c.get('userId')}:places`);
    if (limited) return limited;
    const parsed = placeSearchSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'E_PARSE', issues: parsed.error.issues }, 400);
    try {
      return c.json({ places: await weather.search(parsed.data.q) });
    } catch (error) {
      console.error(JSON.stringify({ msg: 'place search failed', error: errorSummary(error) }));
      return c.json({ error: 'E_UNAVAILABLE', message: 'places could not be looked up right now' }, 502);
    }
  });
  app.post('/api/places/here', requireSession, smallBody, async (c) => {
    const limited = rateGate(c, `${c.get('userId')}:places`);
    if (limited) return limited;
    const parsed = spotSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'E_PARSE', issues: parsed.error.issues }, 400);
    return c.json(await weather.spot(parsed.data));
  });

  // --- MCP: Prisms for AI assistants (src/mcp) ----------------------------------------
  // A token opens one account and says whether it may change anything. It only ever
  // comes in the Authorization header, never a cookie, so a web page cannot use the
  // user's session to reach this; and making or revoking one takes the session, so a
  // token cannot make another.
  app.get('/api/mcp/tokens', requireSession, async (c) => c.json({ tokens: await listTokens(db, c.get('userId')) }));
  app.post(
    '/api/mcp/tokens',
    requireSession,
    bodyLimit({ maxSize: 16 * 1024, onError: (c) => c.json({ error: 'E_TOO_LARGE', message: 'request body exceeds 16 KB' }, 413) }),
    async (c) => {
      const limited = rateGate(c, `${c.get('userId')}:mcp-token`);
      if (limited) return limited;
      const parsed = createTokenSchema.safeParse(await c.req.json().catch(() => null));
      if (!parsed.success) return c.json({ error: 'E_PARSE', issues: parsed.error.issues }, 400);
      const made = await createToken(db, c.get('userId'), parsed.data);
      if (!made) return c.json({ error: 'E_LIMIT', message: `an account holds at most ${MAX_MCP_TOKENS} connections` }, 409);
      c.header('Cache-Control', 'no-store');
      return c.json({ token: made.token, connection: made.view }, 201);
    },
  );
  app.delete('/api/mcp/tokens/:id', requireSession, async (c) => {
    const id = c.req.param('id');
    const gone = /^[0-9a-f-]{36}$/i.test(id) && (await revokeToken(db, c.get('userId'), id));
    return gone ? c.json({ ok: true }) : c.json({ error: 'E_NOT_FOUND', message: 'no such connection' }, 404);
  });

  const mcp = createMcp({
    db,
    // its own limiter: an assistant making many changes never holds up the user's own
    dispatcher: createDispatcher(db, createRateLimiter(options.rateLimit), { enqueueBackstop: options.enqueueBackstop, quietRejections: true }),
    suggestGate: (userId) => endpointLimiter.consume(`${userId}:mcp-suggest`),
    onError: (tool, error) => {
      console.error(JSON.stringify({ msg: 'mcp tool failed', tool, error: errorSummary(error) }));
    },
  });
  // Throttle by client address BEFORE touching Postgres for bearer token lookup, and by
  // account (not token id) after auth so 20 tokens cannot multiply the full-account read ceiling.
  const mcpIpLimiter = createRateLimiter({ limit: localDev ? LOCAL_DEV_LIMITS.mcpCalls : 480, windowMs: 60_000 });
  const mcpLimiter = createRateLimiter({ limit: localDev ? LOCAL_DEV_LIMITS.mcpCalls : 240, windowMs: 60_000 });
  const trustProxy = options.trustProxy ?? false;
  app.all('/api/mcp', async (c) => {
    const ip = clientAddress(c, trustProxy) ?? 'unknown';
    const ipLimit = mcpIpLimiter.consume(ip);
    if (!ipLimit.allowed) {
      c.header('Retry-After', String(ipLimit.retryAfterSeconds));
      return c.json({ error: 'E_RATE_LIMITED', retry_after_seconds: ipLimit.retryAfterSeconds }, 429);
    }
    const principal = await verifyBearer(db, c.req.header('authorization'));
    if (!principal) {
      c.header('WWW-Authenticate', 'Bearer realm="prisms"');
      return c.json({ error: 'E_UNAUTHENTICATED', message: 'send a Prisms connection token (Settings › AI assistants) as "Authorization: Bearer …"' }, 401);
    }
    const r = mcpLimiter.consume(principal.userId);
    if (!r.allowed) {
      c.header('Retry-After', String(r.retryAfterSeconds));
      return c.json({ error: 'E_RATE_LIMITED', retry_after_seconds: r.retryAfterSeconds }, 429);
    }
    return mcp.fetch(c.req.raw, { authInfo: { token: principal.tokenId, clientId: principal.tokenId, scopes: [principal.access], extra: { principal } } });
  });

  return {
    app,
    auth,
    close: async () => {
      await mcp.close();
      await client.end({ timeout: 5 });
    },
  };
}
