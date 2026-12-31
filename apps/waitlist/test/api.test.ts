import { describe, expect, it } from 'vitest';

import { createWaitlistApp } from '../src/api/app.js';
import { sha256Hex } from '../src/api/crypto.js';
import { MemoryWaitlistRepository } from '../src/api/db/memory-repo.js';
import { DevEmailProvider } from '../src/api/email/dev.js';
import { MemoryRateLimiter } from '../src/api/rate-limit.js';

function createTestHarness(overrides?: {
  foundingCap?: number;
  referralGoal?: number;
  webhookSecret?: string;
}) {
  const repo = new MemoryWaitlistRepository();
  const emailProvider = new DevEmailProvider(false);
  const rateLimiter = new MemoryRateLimiter();
  let currentTime = new Date('2026-12-30T12:00:00.000Z');

  const app = createWaitlistApp({
    repo,
    emailProvider,
    rateLimiter,
    publicSiteUrl: 'https://prisms.test',
    foundingCap: overrides?.foundingCap ?? 500,
    referralGoal: overrides?.referralGoal ?? 3,
    resendWebhookSecret: overrides?.webhookSecret,
    devMode: true,
    now: () => currentTime,
  });

  const advanceMs = (ms: number) => {
    currentTime = new Date(currentTime.getTime() + ms);
  };

  const extractConfirmToken = (emailIndex: number): string => {
    const msg = emailProvider.sent[emailIndex];
    if (!msg) throw new Error(`No email at index ${emailIndex}`);
    const match = msg.text.match(/confirm=([a-f0-9]+)/);
    if (!match?.[1]) throw new Error('No confirm token found in email');
    return match[1];
  };

  const extractUnsubscribeToken = (emailIndex: number): string => {
    const msg = emailProvider.sent[emailIndex];
    if (!msg) throw new Error(`No email at index ${emailIndex}`);
    const match = msg.text.match(/unsubscribe=([a-f0-9]+)/);
    if (!match?.[1]) throw new Error('No unsubscribe token found in email');
    return match[1];
  };

  return {
    app,
    repo,
    emailProvider,
    advanceMs,
    extractConfirmToken,
    extractUnsubscribeToken,
  };
}

async function signSvixHeader(
  rawBody: string,
  svixId: string,
  svixTimestamp: string,
  secretBase64: string,
): Promise<string> {
  const binary = atob(secretBase64);
  const keyBytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) keyBytes[i] = binary.charCodeAt(i);

  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes.buffer,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`${svixId}.${svixTimestamp}.${rawBody}`),
  );
  let sigStr = '';
  const arr = new Uint8Array(sig);
  for (let i = 0; i < arr.length; i += 1) sigStr += String.fromCharCode(arr[i] ?? 0);
  return `v1,${btoa(sigStr)}`;
}

describe('waitlist Hono API', () => {
  it('supports full signup -> double opt-in -> founding #1 -> platform preference flow', async () => {
    const h = createTestHarness({ foundingCap: 2, referralGoal: 3 });

    // Initial stats
    const statsBefore = await h.app.request('/api/waitlist/stats');
    expect(statsBefore.status).toBe(200);
    expect(await statsBefore.json()).toEqual({
      foundingCap: 2,
      confirmedCount: 0,
      foundingRemaining: 2,
      referralGoal: 3,
    });

    // Submit signup
    const signupRes = await h.app.request('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'Alice@Example.com',
        utmSource: 'hn',
      }),
    });
    expect(signupRes.status).toBe(200);
    const signupBody = (await signupRes.json()) as {
      ok: boolean;
      preferenceToken: string;
      devConfirmUrl: string;
    };
    expect(signupBody.ok).toBe(true);
    expect(signupBody.preferenceToken).toBeTruthy();
    expect(h.emailProvider.sent).toHaveLength(1);

    // Save platform preference
    const prefRes = await h.app.request('/api/waitlist/preferences', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        preferenceToken: signupBody.preferenceToken,
        platform: 'desktop',
      }),
    });
    expect(prefRes.status).toBe(200);

    // Confirm email
    const token = h.extractConfirmToken(0);
    const confirmRes = await h.app.request('/api/waitlist/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    expect(confirmRes.status).toBe(200);
    const confirmBody = (await confirmRes.json()) as {
      signupNumber: number;
      perkTier: string;
      referralCode: string;
      platformInterest: string;
    };
    expect(confirmBody.signupNumber).toBe(1);
    expect(confirmBody.perkTier).toBe('founding_500');
    expect(confirmBody.platformInterest).toBe('desktop');
    expect(h.emailProvider.syncedContacts).toEqual([
      { email: 'alice@example.com', perkTier: 'founding_500', signupNumber: 1 },
    ]);

    // Anti-enumeration on duplicate confirmed signup
    const dupRes = await h.app.request('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'alice@example.com' }),
    });
    expect(dupRes.status).toBe(200);
    expect(await dupRes.json()).toMatchObject({ ok: true });
    // Should not send a second confirmation email to already-confirmed user
    expect(h.emailProvider.sent).toHaveLength(2); // 1 confirm + 1 welcome
  });

  it('drops honeypot submissions silently and rejects disposable emails', async () => {
    const h = createTestHarness();

    const botRes = await h.app.request('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bot@example.com', website: 'https://spam.invalid' }),
    });
    expect(botRes.status).toBe(200);
    expect(h.repo.getAll()).toHaveLength(0);
    expect(h.emailProvider.sent).toHaveLength(0);

    const burnerRes = await h.app.request('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'throwaway@mailinator.com' }),
    });
    expect(burnerRes.status).toBe(400);
  });

  it('prevents +alias farming of Founding slots and self-referrals', async () => {
    const h = createTestHarness({ foundingCap: 5, referralGoal: 2 });

    await h.app.request('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'owner@gmail.com' }),
    });
    const confirm1 = await h.app.request('/api/waitlist/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: h.extractConfirmToken(0) }),
    });
    const owner = (await confirm1.json()) as { referralCode: string; perkTier: string };
    expect(owner.perkTier).toBe('founding_500');

    // Alias using dots + tag and own referral code
    const sentBeforeAlias = h.emailProvider.sent.length;
    await h.app.request('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'o.w.n.e.r+second@gmail.com',
        referralCode: owner.referralCode,
      }),
    });
    const confirm2 = await h.app.request('/api/waitlist/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: h.extractConfirmToken(sentBeforeAlias) }),
    });
    const alias = (await confirm2.json()) as { perkTier: string; signupNumber: number };
    expect(alias.signupNumber).toBe(2);
    expect(alias.perkTier).toBe('early_bird');

    const storedOwner = await h.repo.findByEmail('owner@gmail.com');
    expect(await h.repo.countConfirmedReferrals(storedOwner!.id)).toBe(0);
  });

  it('upgrades early_bird to founding_referral after 3 confirmed referrals', async () => {
    const h = createTestHarness({ foundingCap: 1, referralGoal: 3 });

    const signAndConfirm = async (email: string, referralCode?: string) => {
      const idx = h.emailProvider.sent.length;
      await h.app.request('/api/waitlist', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, referralCode }),
      });
      const res = await h.app.request('/api/waitlist/confirm', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: h.extractConfirmToken(idx) }),
      });
      return (await res.json()) as { perkTier: string; referralCode: string; signupNumber: number };
    };

    const founding = await signAndConfirm('first@example.com');
    expect(founding.perkTier).toBe('founding_500');

    const earlyBird = await signAndConfirm('second@example.com');
    expect(earlyBird.perkTier).toBe('early_bird');

    await signAndConfirm('friend1@example.com', earlyBird.referralCode);
    await signAndConfirm('friend2@example.com', earlyBird.referralCode);
    expect((await h.repo.findByEmail('second@example.com'))?.perkTier).toBe('early_bird');

    await signAndConfirm('friend3@example.com', earlyBird.referralCode);
    expect((await h.repo.findByEmail('second@example.com'))?.perkTier).toBe('founding_referral');
  });

  it('rejects expired confirmation tokens', async () => {
    const h = createTestHarness();
    await h.app.request('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'late@example.com' }),
    });
    const token = h.extractConfirmToken(0);

    h.advanceMs(25 * 60 * 60 * 1000);
    const res = await h.app.request('/api/waitlist/confirm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    });
    expect(res.status).toBe(410);
  });

  it('handles RFC 8058 one-click unsubscribe POST', async () => {
    const h = createTestHarness();
    await h.app.request('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'unsub@example.com' }),
    });
    const unsubToken = h.extractUnsubscribeToken(0);

    const res = await h.app.request(`/api/waitlist/unsubscribe?token=${unsubToken}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click',
    });
    expect(res.status).toBe(200);
    const updated = await h.repo.findByEmail('unsub@example.com');
    expect(updated?.status).toBe('unsubscribed');
    expect(updated?.unsubscribeTokenHash).toBe(await sha256Hex(unsubToken));
  });

  it('verifies Resend Svix webhook signatures and updates bounced/complained rows', async () => {
    const secretBase64 = btoa('test-webhook-secret-key-bytes-32');
    const h = createTestHarness({ webhookSecret: `whsec_${secretBase64}` });

    await h.app.request('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'bounced@example.com' }),
    });

    const payload = JSON.stringify({
      type: 'email.bounced',
      data: { to: ['bounced@example.com'] },
    });
    const badRes = await h.app.request('/api/webhooks/resend', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'svix-id': 'msg_1',
        'svix-timestamp': String(Math.floor(Date.parse('2026-12-30T12:00:00.000Z') / 1000)),
        'svix-signature': 'v1,invalid',
      },
      body: payload,
    });
    expect(badRes.status).toBe(401);

    const ts = String(Math.floor(Date.parse('2026-12-30T12:00:00.000Z') / 1000));
    const validSig = await signSvixHeader(payload, 'msg_2', ts, secretBase64);
    const goodRes = await h.app.request('/api/webhooks/resend', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'svix-id': 'msg_2',
        'svix-timestamp': ts,
        'svix-signature': validSig,
      },
      body: payload,
    });
    expect(goodRes.status).toBe(200);
    expect((await h.repo.findByEmail('bounced@example.com'))?.status).toBe('bounced');
  });
});
