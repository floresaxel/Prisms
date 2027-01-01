import { Hono } from 'hono';
import { z } from 'zod';

import {
  generateReferralCode,
  generateUuidV7,
  randomTokenHex,
  sha256Hex,
  verifyResendWebhookSignature,
} from './crypto.js';
import type { WaitlistRepository } from './db/repository.js';
import { PLATFORM_INTERESTS, type PlatformInterest } from './db/schema.js';
import type { EmailProvider } from './email/provider.js';
import { renderConfirmedWelcomeEmail, renderConfirmEmail } from './email/templates.js';
import { computeCanonicalKey, isDisposableEmail, normalizeEmail } from './email-normalize.js';
import type { RateLimiter } from './rate-limit.js';
import { verifyTurnstileToken } from './turnstile.js';

export interface WaitlistAppDeps {
  repo: WaitlistRepository;
  emailProvider: EmailProvider;
  rateLimiter: RateLimiter;
  publicSiteUrl: string;
  foundingCap: number;
  referralGoal: number;
  turnstileSecretKey?: string;
  resendWebhookSecret?: string;
  /** Only enabled in local Vite dev mode so developers can confirm without SMTP. */
  devMode?: boolean;
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

const CONFIRM_TTL_MS = 24 * 60 * 60 * 1000;

const signupSchema = z.object({
  email: z.string().trim().min(3).max(254).email('Please enter a valid email address.'),
  turnstileToken: z.string().max(4096).optional(),
  website: z.string().max(256).optional(), // honeypot
  referralCode: z.string().trim().max(32).optional(),
  utmSource: z.string().trim().max(120).optional(),
  utmMedium: z.string().trim().max(120).optional(),
  utmCampaign: z.string().trim().max(120).optional(),
});

const resendSchema = z.object({
  email: z.string().trim().min(3).max(254).email('Please enter a valid email address.'),
  turnstileToken: z.string().max(4096).optional(),
});

const confirmSchema = z.object({
  token: z.string().trim().min(16).max(256),
});

const preferencesSchema = z.object({
  preferenceToken: z.string().trim().min(16).max(256),
  platform: z.enum(PLATFORM_INTERESTS),
});

const unsubscribeSchema = z.object({
  token: z.string().trim().min(16).max(256),
});

const resendWebhookSchema = z.object({
  type: z.string(),
  data: z
    .object({
      to: z.union([z.array(z.string()), z.string()]).optional(),
    })
    .optional(),
});

function getClientIp(request: Request): string {
  return (
    request.headers.get('cf-connecting-ip') ??
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ??
    request.headers.get('x-real-ip') ??
    'unknown'
  );
}

function buildSiteUrl(base: string, query: Record<string, string>): string {
  const url = new URL(base.endsWith('/') ? base : `${base}/`);
  for (const [k, v] of Object.entries(query)) {
    url.searchParams.set(k, v);
  }
  return url.toString();
}

function cleanOptional(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function createWaitlistApp(deps: WaitlistAppDeps): Hono {
  const app = new Hono();
  const nowFn = deps.now ?? (() => new Date());
  const siteBase = deps.publicSiteUrl.replace(/\/+$/, '');
  const oneClickUnsub = (token: string) => `${siteBase}/api/waitlist/unsubscribe?token=${encodeURIComponent(token)}`;

  app.onError((err, c) => {
    console.error('waitlist API error:', err instanceof Error ? err.message : String(err));
    return c.json({ ok: false, error: 'Something went wrong. Please try again.' }, 500);
  });

  app.use('/api/*', async (c, next) => {
    await next();
    if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store');
  });

  // Public live stats for the Founding Member counter.
  app.get('/api/waitlist/stats', async (c) => {
    const stats = await deps.repo.getStats(deps.foundingCap);
    c.header('Cache-Control', 'public, max-age=30, s-maxage=30');
    return c.json({
      foundingCap: stats.foundingCap,
      confirmedCount: stats.confirmedCount,
      foundingRemaining: stats.foundingRemaining,
      referralGoal: deps.referralGoal,
    });
  });

  // Primary waitlist sign-up endpoint.
  app.post('/api/waitlist', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body.' }, 400);
    }

    const parsed = signupSchema.safeParse(rawBody);
    if (!parsed.success) {
      const firstIssue = parsed.error.issues[0]?.message ?? 'Please enter a valid email address.';
      return c.json({ ok: false, error: firstIssue }, 400);
    }

    const data = parsed.data;

    // Silent honeypot success so bots do not learn why their submission was dropped.
    if (data.website && data.website.trim().length > 0) {
      return c.json({
        ok: true,
        message: 'Check your inbox to confirm your email and lock in your spot.',
      });
    }

    const ip = getClientIp(c.req.raw);
    const ipHash = await sha256Hex(`ip:${ip}`);
    const ipLimit = await deps.rateLimiter.check(`signup:ip:${ipHash}`, 10, 600);
    if (!ipLimit.allowed) {
      return c.json(
        { ok: false, error: 'Too many requests. Please wait a few minutes and try again.' },
        429,
      );
    }

    const email = normalizeEmail(data.email);
    const canonicalKey = computeCanonicalKey(email);

    // Verify Turnstile BEFORE incrementing per-email quota so invalid bot requests
    // cannot lock out a victim's address.
    const turnstile = await verifyTurnstileToken(
      data.turnstileToken,
      deps.turnstileSecretKey,
      ip === 'unknown' ? undefined : ip,
      { allowDevBypass: Boolean(deps.devMode), fetchImpl: deps.fetchImpl },
    );
    if (!turnstile.success) {
      return c.json(
        { ok: false, error: 'Security verification failed. Please refresh and try again.' },
        400,
      );
    }

    const emailHash = await sha256Hex(`email:${canonicalKey}`);
    const emailLimit = await deps.rateLimiter.check(`signup:email:${emailHash}`, 4, 600);
    if (!emailLimit.allowed) {
      return c.json(
        { ok: false, error: 'Please wait a few minutes before requesting another confirmation.' },
        429,
      );
    }

    if (isDisposableEmail(email)) {
      return c.json(
        { ok: false, error: 'Please use a permanent email address so we can deliver your launch perk.' },
        400,
      );
    }

    const now = nowFn();
    const rawConfirmToken = randomTokenHex(32);
    const rawPreferenceToken = randomTokenHex(24);
    const rawUnsubscribeToken = randomTokenHex(32);

    const [confirmTokenHash, preferenceTokenHash, unsubscribeTokenHash] = await Promise.all([
      sha256Hex(rawConfirmToken),
      sha256Hex(rawPreferenceToken),
      sha256Hex(rawUnsubscribeToken),
    ]);

    const result = await deps.repo.createOrRefreshPending({
      id: generateUuidV7(now.getTime()),
      email,
      canonicalKey,
      referralCode: generateReferralCode(8),
      referredByCode: cleanOptional(data.referralCode),
      utmSource: cleanOptional(data.utmSource),
      utmMedium: cleanOptional(data.utmMedium),
      utmCampaign: cleanOptional(data.utmCampaign),
      confirmTokenHash,
      confirmExpiresAt: new Date(now.getTime() + CONFIRM_TTL_MS),
      preferenceTokenHash,
      unsubscribeTokenHash,
      now,
    });

    // Anti-enumeration: return the same 200 response for already confirmed or suppressed (bounced) emails.
    if (result.outcome === 'already_confirmed' || result.outcome === 'suppressed') {
      return c.json({
        ok: true,
        message: 'Check your inbox to confirm your email and lock in your spot.',
      });
    }

    const confirmUrl = buildSiteUrl(siteBase, { confirm: rawConfirmToken });
    const unsubscribeUrl = buildSiteUrl(siteBase, { unsubscribe: rawUnsubscribeToken });
    const tpl = renderConfirmEmail({
      confirmUrl,
      unsubscribeUrl,
      foundingCap: deps.foundingCap,
    });

    await deps.emailProvider.send({
      to: email,
      subject: tpl.subject,
      html: tpl.html,
      text: tpl.text,
      unsubscribeUrl,
      oneClickUnsubscribeUrl: oneClickUnsub(rawUnsubscribeToken),
    });

    return c.json({
      ok: true,
      message: 'Check your inbox to confirm your email and lock in your spot.',
      preferenceToken: rawPreferenceToken,
      ...(deps.devMode ? { devConfirmUrl: confirmUrl } : {}),
    });
  });

  // Rate-limited resend endpoint (anti-enumeration 200 even if unknown or confirmed).
  app.post('/api/waitlist/resend', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body.' }, 400);
    }

    const parsed = resendSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Please enter a valid email address.' }, 400);
    }

    const ip = getClientIp(c.req.raw);
    const ipHash = await sha256Hex(`ip:${ip}`);
    const limit = await deps.rateLimiter.check(`resend:ip:${ipHash}`, 5, 600);
    if (!limit.allowed) {
      return c.json(
        { ok: false, error: 'Please wait a few minutes before resending.' },
        429,
      );
    }

    const turnstile = await verifyTurnstileToken(
      parsed.data.turnstileToken,
      deps.turnstileSecretKey,
      ip === 'unknown' ? undefined : ip,
      { allowDevBypass: Boolean(deps.devMode), fetchImpl: deps.fetchImpl },
    );
    if (!turnstile.success) {
      return c.json(
        { ok: false, error: 'Security verification failed. Please refresh and try again.' },
        400,
      );
    }

    const email = normalizeEmail(parsed.data.email);
    const canonicalKey = computeCanonicalKey(email);
    const emailHash = await sha256Hex(`email:${canonicalKey}`);
    const emailLimit = await deps.rateLimiter.check(`resend:email:${emailHash}`, 3, 600);
    if (!emailLimit.allowed) {
      return c.json(
        { ok: false, error: 'Please wait a few minutes before resending.' },
        429,
      );
    }

    const existing = await deps.repo.findByEmail(email);

    let devConfirmUrl: string | undefined;
    if (existing && existing.status === 'pending') {
      const now = nowFn();
      const rawConfirmToken = randomTokenHex(32);
      const rawUnsubscribeToken = randomTokenHex(32);
      const [confirmTokenHash, unsubscribeTokenHash] = await Promise.all([
        sha256Hex(rawConfirmToken),
        sha256Hex(rawUnsubscribeToken),
      ]);
      const updated = await deps.repo.refreshConfirmToken(
        existing.id,
        confirmTokenHash,
        new Date(now.getTime() + CONFIRM_TTL_MS),
        unsubscribeTokenHash,
        now,
      );

      if (updated) {
        const confirmUrl = buildSiteUrl(siteBase, { confirm: rawConfirmToken });
        const unsubscribeUrl = buildSiteUrl(siteBase, { unsubscribe: rawUnsubscribeToken });
        const tpl = renderConfirmEmail({
          confirmUrl,
          unsubscribeUrl,
          foundingCap: deps.foundingCap,
        });

        await deps.emailProvider.send({
          to: email,
          subject: tpl.subject,
          html: tpl.html,
          text: tpl.text,
          unsubscribeUrl,
          oneClickUnsubscribeUrl: oneClickUnsub(rawUnsubscribeToken),
        });

        if (deps.devMode) {
          devConfirmUrl = confirmUrl;
        }
      }
    }

    return c.json({
      ok: true,
      message: 'If that address is waiting for confirmation, we sent a fresh link.',
      ...(devConfirmUrl ? { devConfirmUrl } : {}),
    });
  });

  // Shared confirm helper for POST (SPA receipt) and GET (direct link fallback).
  const runConfirm = async (rawToken: string) => {
    const tokenHash = await sha256Hex(rawToken);
    const rawWelcomeUnsubToken = randomTokenHex(32);
    const welcomeUnsubHash = await sha256Hex(rawWelcomeUnsubToken);
    const result = await deps.repo.confirmByTokenHash(
      tokenHash,
      deps.foundingCap,
      deps.referralGoal,
      nowFn(),
      welcomeUnsubHash,
    );

    if (result.outcome === 'invalid') {
      return { status: 400 as const, body: { ok: false, error: 'This confirmation link is invalid or was already used.' } };
    }
    if (result.outcome === 'expired') {
      return { status: 410 as const, body: { ok: false, error: 'This confirmation link has expired. Enter your email again to get a fresh link.' } };
    }

    const { signup, confirmedReferrals } = result;
    const referralUrl = buildSiteUrl(siteBase, { ref: signup.referralCode });

    if (result.outcome === 'confirmed' && signup.signupNumber !== null) {
      const unsubscribeUrl = buildSiteUrl(siteBase, { unsubscribe: rawWelcomeUnsubToken });
      const tpl = renderConfirmedWelcomeEmail({
        signupNumber: signup.signupNumber,
        perkTier: signup.perkTier,
        referralUrl,
        unsubscribeUrl,
        foundingCap: deps.foundingCap,
        referralGoal: deps.referralGoal,
      });

      await Promise.allSettled([
        deps.emailProvider.send({
          to: signup.email,
          subject: tpl.subject,
          html: tpl.html,
          text: tpl.text,
          unsubscribeUrl,
          oneClickUnsubscribeUrl: oneClickUnsub(rawWelcomeUnsubToken),
        }),
        deps.emailProvider.syncConfirmedContact(signup.email, signup.perkTier, signup.signupNumber),
      ]);
    }

    return {
      status: 200 as const,
      body: {
        ok: true,
        alreadyConfirmed: result.outcome === 'already_confirmed',
        signupNumber: signup.signupNumber,
        perkTier: signup.perkTier,
        referralCode: signup.referralCode,
        referralUrl,
        confirmedReferrals,
        referralGoal: deps.referralGoal,
        platformInterest: signup.platformInterest,
      },
    };
  };

  app.post('/api/waitlist/confirm', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body.' }, 400);
    }

    const parsed = confirmSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid confirmation token.' }, 400);
    }

    const res = await runConfirm(parsed.data.token);
    return c.json(res.body, res.status);
  });

  app.get('/api/waitlist/confirm', async (c) => {
    const token = c.req.query('token') ?? '';
    if (token.length < 16) {
      return c.redirect(buildSiteUrl(siteBase, { confirm_error: 'invalid' }), 302);
    }
    const res = await runConfirm(token);
    if (!res.body.ok) {
      return c.redirect(
        buildSiteUrl(siteBase, { confirm_error: res.status === 410 ? 'expired' : 'invalid' }),
        302,
      );
    }
    return c.redirect(
      buildSiteUrl(siteBase, {
        confirmed: '1',
        number: String(res.body.signupNumber ?? ''),
        tier: res.body.perkTier ?? '',
        ref_code: res.body.referralCode ?? '',
      }),
      302,
    );
  });

  // Optional 1-click platform preference update after submitting email.
  app.post('/api/waitlist/preferences', async (c) => {
    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON request body.' }, 400);
    }

    const parsed = preferencesSchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.json({ ok: false, error: 'Invalid preference selection.' }, 400);
    }

    const tokenHash = await sha256Hex(parsed.data.preferenceToken);
    const updated = await deps.repo.updatePlatformInterest(
      tokenHash,
      parsed.data.platform as PlatformInterest,
      nowFn(),
    );

    if (!updated) {
      return c.json({ ok: false, error: 'Preference session expired.' }, 404);
    }

    return c.json({ ok: true, platform: parsed.data.platform });
  });

  // Unsubscribe supports both SPA POST JSON and RFC 8058 One-Click POST form/query.
  app.post('/api/waitlist/unsubscribe', async (c) => {
    const queryToken = c.req.query('token');
    let token: string | undefined = queryToken;

    if (!token) {
      const contentType = c.req.header('content-type') ?? '';
      if (contentType.includes('application/json')) {
        try {
          const parsed = unsubscribeSchema.safeParse(await c.req.json());
          if (parsed.success) token = parsed.data.token;
        } catch {
          return c.json({ ok: false, error: 'Invalid JSON request body.' }, 400);
        }
      } else {
        const textBody = await c.req.text();
        const form = new URLSearchParams(textBody);
        token = form.get('token') ?? undefined;
      }
    }

    if (!token || token.length < 16) {
      return c.json({ ok: false, error: 'Invalid unsubscribe token.' }, 400);
    }

    const tokenHash = await sha256Hex(token);
    await deps.repo.unsubscribeByTokenHash(tokenHash, nowFn());

    return c.json({
      ok: true,
      message: 'You have been unsubscribed from Prisms waitlist emails.',
    });
  });

  app.get('/api/waitlist/unsubscribe', async (c) => {
    const token = c.req.query('token') ?? '';
    if (token.length >= 16) {
      const tokenHash = await sha256Hex(token);
      await deps.repo.unsubscribeByTokenHash(tokenHash, nowFn());
    }
    return c.redirect(buildSiteUrl(siteBase, { unsubscribed: '1' }), 302);
  });

  // Resend (Svix) bounce & complaint webhook.
  app.post('/api/webhooks/resend', async (c) => {
    if (!deps.resendWebhookSecret) {
      return c.json({ ok: false, error: 'Webhook secret is not configured.' }, 503);
    }

    const rawBody = await c.req.text();
    const isValid = await verifyResendWebhookSignature(
      rawBody,
      {
        svixId: c.req.header('svix-id'),
        svixTimestamp: c.req.header('svix-timestamp'),
        svixSignature: c.req.header('svix-signature'),
      },
      deps.resendWebhookSecret,
      nowFn().getTime(),
    );

    if (!isValid) {
      return c.json({ ok: false, error: 'Invalid webhook signature.' }, 401);
    }

    let eventJson: unknown;
    try {
      eventJson = JSON.parse(rawBody);
    } catch {
      return c.json({ ok: false, error: 'Invalid JSON payload.' }, 400);
    }

    const parsed = resendWebhookSchema.safeParse(eventJson);
    if (!parsed.success) {
      return c.json({ ok: true, ignored: true });
    }

    const targetStatus =
      parsed.data.type === 'email.bounced'
        ? 'bounced'
        : parsed.data.type === 'email.complained'
          ? 'unsubscribed'
          : null;

    if (!targetStatus) {
      return c.json({ ok: true, ignored: true });
    }

    const rawRecipients = parsed.data.data?.to;
    const recipients = Array.isArray(rawRecipients)
      ? rawRecipients
      : rawRecipients
        ? [rawRecipients]
        : [];

    const now = nowFn();
    for (const recipient of recipients) {
      await deps.repo.markStatusByEmail(normalizeEmail(recipient), targetStatus, now);
    }

    return c.json({ ok: true, processed: recipients.length });
  });

  return app;
}
