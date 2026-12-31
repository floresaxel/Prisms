import { createWaitlistApp } from '../../src/api/app.js';
import { NeonWaitlistRepository } from '../../src/api/db/neon-repo.js';
import { ResendEmailProvider } from '../../src/api/email/resend.js';
import { KvRateLimiter, MemoryRateLimiter } from '../../src/api/rate-limit.js';

export interface Env {
  DATABASE_URL: string;
  RESEND_API_KEY: string;
  RESEND_FROM_EMAIL?: string;
  RESEND_AUDIENCE_ID?: string;
  RESEND_WEBHOOK_SECRET?: string;
  TURNSTILE_SECRET_KEY?: string;
  PUBLIC_SITE_URL?: string;
  FOUNDING_CAP?: string;
  REFERRAL_GOAL?: string;
  RATE_LIMIT_KV?: KVNamespace;
}

const fallbackLimiter = new MemoryRateLimiter();

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const onRequest: PagesFunction<Env> = async (context) => {
  const env = context.env;
  const publicSiteUrl = env.PUBLIC_SITE_URL || new URL(context.request.url).origin;

  const app = createWaitlistApp({
    repo: new NeonWaitlistRepository(env.DATABASE_URL),
    emailProvider: new ResendEmailProvider({
      apiKey: env.RESEND_API_KEY,
      fromEmail: env.RESEND_FROM_EMAIL || 'Prisms <hello@mail.prisms.app>',
      audienceId: env.RESEND_AUDIENCE_ID || undefined,
    }),
    rateLimiter: env.RATE_LIMIT_KV ? new KvRateLimiter(env.RATE_LIMIT_KV) : fallbackLimiter,
    publicSiteUrl,
    foundingCap: parsePositiveInt(env.FOUNDING_CAP, 500),
    referralGoal: parsePositiveInt(env.REFERRAL_GOAL, 3),
    turnstileSecretKey: env.TURNSTILE_SECRET_KEY || undefined,
    resendWebhookSecret: env.RESEND_WEBHOOK_SECRET || undefined,
    devMode: false,
  });

  // hono 5 has no Pages adapter any more; this is all its `handle` did. (waitUntil keeps its `this`.)
  return app.fetch(context.request, env, {
    waitUntil: (promise) => context.waitUntil(promise),
    passThroughOnException: () => context.passThroughOnException(),
    props: {},
  });
};
