import { neon } from '@neondatabase/serverless';
import { Resend } from 'resend';

import { randomTokenHex, sha256Hex } from '../src/api/crypto.js';
import type { PerkTier } from '../src/api/db/schema.js';
import { renderLaunchInviteEmail } from '../src/api/email/templates.js';

interface CandidateRow {
  id: string;
  email: string;
  signup_number: number;
  perk_tier: PerkTier;
}

function parseArgs(argv: string[]): { limit: number; send: boolean } {
  let limit = 200;
  let send = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--send') {
      send = true;
    } else if (arg === '--dry-run') {
      send = false;
    } else if (arg === '--limit' && argv[i + 1]) {
      const parsed = Number.parseInt(argv[i + 1] ?? '', 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        limit = parsed;
      }
      i += 1;
    }
  }

  return { limit, send };
}

function buildUrl(base: string, params: Record<string, string>): string {
  const url = new URL(base);
  for (const [k, v] of Object.entries(params)) {
    url.searchParams.set(k, v);
  }
  return url.toString();
}

async function main(): Promise<void> {
  const { limit, send } = parseArgs(process.argv.slice(2));
  const databaseUrl = process.env.DATABASE_URL;
  const resendApiKey = process.env.RESEND_API_KEY;
  const fromEmail = process.env.RESEND_FROM_EMAIL ?? 'Prisms <hello@mail.prisms.app>';
  const claimBaseUrl = process.env.PUBLIC_APP_CLAIM_URL ?? 'https://app.prisms.app/claim';
  const siteBaseUrl = process.env.PUBLIC_SITE_URL ?? 'https://prisms.app';

  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required.');
  }
  if (send && !resendApiKey) {
    throw new Error('RESEND_API_KEY is required when passing --send.');
  }

  const sql = neon(databaseUrl);
  const rows = (await sql.query(
    `SELECT id, email, signup_number, perk_tier
     FROM waitlist_signups
     WHERE status = 'confirmed'
       AND notified_at IS NULL
       AND signup_number IS NOT NULL
     ORDER BY
       CASE perk_tier
         WHEN 'founding_500' THEN 1
         WHEN 'founding_referral' THEN 2
         ELSE 3
       END ASC,
       signup_number ASC
     LIMIT $1`,
    [limit],
  )) as CandidateRow[];

  console.log(
    `Found ${rows.length} confirmed, unnotified recipients (limit=${limit}, mode=${send ? 'SEND' : 'DRY-RUN'}).`,
  );

  if (rows.length === 0) return;

  if (!send) {
    for (const row of rows.slice(0, 10)) {
      console.log(`  [dry-run] #${String(row.signup_number).padStart(3, '0')} (${row.perk_tier}) ${row.email}`);
    }
    if (rows.length > 10) {
      console.log(`  ... and ${rows.length - 10} more`);
    }
    console.log('Re-run with --send to generate claim tokens and dispatch emails.');
    return;
  }

  const resend = new Resend(resendApiKey);
  let sentCount = 0;

  for (const row of rows) {
    const rawClaimToken = randomTokenHex(32);
    const rawUnsubscribeToken = randomTokenHex(32);
    const [claimTokenHash, unsubscribeTokenHash] = await Promise.all([
      sha256Hex(rawClaimToken),
      sha256Hex(rawUnsubscribeToken),
    ]);

    // Persist claim & unsubscribe token hashes BEFORE sending email so recipients never hold
    // an invalid claim link if the DB write or process fails mid-wave.
    const claimed = (await sql.query(
      `UPDATE waitlist_signups
       SET claim_token_hash = $2,
           unsubscribe_token_hash = $3,
           updated_at = now()
       WHERE id = $1 AND notified_at IS NULL
       RETURNING id`,
      [row.id, claimTokenHash, unsubscribeTokenHash],
    )) as Array<{ id: string }>;
    if (claimed.length === 0) continue;

    const claimUrl = buildUrl(claimBaseUrl, { token: rawClaimToken });
    const unsubscribeUrl = buildUrl(siteBaseUrl, { unsubscribe: rawUnsubscribeToken });
    const oneClickUrl = buildUrl(`${siteBaseUrl.replace(/\/+$/, '')}/api/waitlist/unsubscribe`, { token: rawUnsubscribeToken });

    const tpl = renderLaunchInviteEmail({
      signupNumber: row.signup_number,
      perkTier: row.perk_tier,
      claimUrl,
      unsubscribeUrl,
    });

    const { error } = await resend.emails.send({
      from: fromEmail,
      to: [row.email],
      subject: tpl.subject,
      html: tpl.html,
      text: tpl.text,
      headers: {
        'List-Unsubscribe': `<${oneClickUrl}>`,
        'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
      },
    });

    if (error) {
      console.error(`Failed to send to ${row.email}: ${error.message}`);
      continue;
    }

    await sql.query(
      `UPDATE waitlist_signups
       SET notified_at = now(),
           updated_at = now()
       WHERE id = $1`,
      [row.id],
    );

    sentCount += 1;
    console.log(`Sent launch invite #${String(row.signup_number).padStart(3, '0')} -> ${row.email}`);
  }

  console.log(`Launch wave complete: sent ${sentCount} of ${rows.length}.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
