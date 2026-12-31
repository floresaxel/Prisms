import type { PerkTier } from '../db/schema.js';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function wrapEmailLayout(params: {
  preheader: string;
  heading: string;
  bodyHtml: string;
  ctaLabel: string;
  ctaUrl: string;
  footerNote: string;
  unsubscribeUrl: string;
}): string {
  const { preheader, heading, bodyHtml, ctaLabel, ctaUrl, footerNote, unsubscribeUrl } = params;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${escapeHtml(heading)}</title>
</head>
<body style="margin:0;padding:0;background-color:#F4F5F7;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#0E1726;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(preheader)}</div>
  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#F4F5F7;padding:32px 16px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:540px;background-color:#FFFFFF;border:1px solid #D5DAE3;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="padding:28px 32px 0 32px;">
              <p style="margin:0 0 20px 0;font-family:'Space Grotesk',Inter,-apple-system,sans-serif;font-size:18px;font-weight:500;letter-spacing:0.02em;color:#0E1726;">Prisms</p>
              <h1 style="margin:0 0 14px 0;font-size:24px;line-height:1.25;font-weight:650;letter-spacing:-0.02em;color:#0E1726;">${escapeHtml(heading)}</h1>
              <div style="font-size:15px;line-height:1.6;color:#4A5568;">
                ${bodyHtml}
              </div>
              <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:24px 0 28px 0;">
                <tr>
                  <td style="background-color:#2459E6;border-radius:8px;">
                    <a href="${escapeHtml(ctaUrl)}" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:600;color:#FFFFFF;text-decoration:none;border-radius:8px;">${escapeHtml(ctaLabel)}</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:18px 32px 24px 32px;background-color:#F4F5F7;border-top:1px solid #D5DAE3;font-size:12px;line-height:1.5;color:#4A5568;">
              <p style="margin:0 0 6px 0;">${escapeHtml(footerNote)}</p>
              <p style="margin:0;">
                <a href="${escapeHtml(unsubscribeUrl)}" style="color:#1A45B8;text-decoration:underline;">Unsubscribe</a>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function renderConfirmEmail(params: {
  confirmUrl: string;
  unsubscribeUrl: string;
  foundingCap: number;
}): { subject: string; html: string; text: string } {
  const { confirmUrl, unsubscribeUrl, foundingCap } = params;
  const subject = 'Confirm your email for Prisms early access';
  const html = wrapEmailLayout({
    preheader: 'One click locks in your waitlist position and launch perk.',
    heading: 'Confirm your spot on the waitlist',
    bodyHtml: `
      <p style="margin:0 0 12px 0;">Thanks for joining the Prisms pre-launch list. Click below to verify your email and lock in your queue number.</p>
      <p style="margin:0;">The first ${foundingCap} confirmed members receive Founding Member perks at launch. This link expires in 24 hours.</p>
    `,
    ctaLabel: 'Confirm email address',
    ctaUrl: confirmUrl,
    footerNote: 'If you did not request this email, you can safely ignore it.',
    unsubscribeUrl,
  });

  const text = [
    'Confirm your spot on the Prisms waitlist',
    '',
    'Click the link below to verify your email and lock in your queue number.',
    `The first ${foundingCap} confirmed members receive Founding Member perks at launch.`,
    '',
    confirmUrl,
    '',
    'This link expires in 24 hours.',
    'If you did not request this email, you can ignore it.',
    '',
    `Unsubscribe: ${unsubscribeUrl}`,
  ].join('\n');

  return { subject, html, text };
}

export function renderConfirmedWelcomeEmail(params: {
  signupNumber: number;
  perkTier: PerkTier;
  referralUrl: string;
  unsubscribeUrl: string;
  foundingCap: number;
  referralGoal: number;
}): { subject: string; html: string; text: string } {
  const { signupNumber, perkTier, referralUrl, unsubscribeUrl, foundingCap, referralGoal } = params;
  const padded = String(signupNumber).padStart(3, '0');
  const isFounding = perkTier === 'founding_500' || perkTier === 'founding_referral';

  const tierLabel = isFounding ? 'Founding Member' : 'Early Bird';
  const perkSummary = isFounding
    ? 'You have locked in a Founding Member badge, 50% off Prisms Pro for life, Wave 1 early access, and priority feature voting.'
    : `You have locked in 30% off your first year of Prisms Pro and Wave 2 access. Share your link below and refer ${referralGoal} confirmed friends to upgrade to Founding Member perks.`;

  const subject = `You are confirmed: Prisms #${padded} (${tierLabel})`;
  const html = wrapEmailLayout({
    preheader: `${tierLabel} status locked in as member #${padded}.`,
    heading: `You are in: Member #${padded}`,
    bodyHtml: `
      <p style="margin:0 0 12px 0;">Your email is confirmed and your tier is set to <strong style="color:#0E1726;">${escapeHtml(tierLabel)}</strong>.</p>
      <p style="margin:0 0 12px 0;">${escapeHtml(perkSummary)}</p>
      <p style="margin:0 0 8px 0;font-size:13px;color:#4A5568;">Your personal referral link (counts after a friend confirms their email):</p>
      <p style="margin:0;padding:10px 12px;background-color:#EEF3FF;border:1px solid #C9D8FF;border-radius:8px;font-family:'JetBrains Mono',ui-monospace,monospace;font-size:13px;color:#1A45B8;word-break:break-all;">${escapeHtml(referralUrl)}</p>
    `,
    ctaLabel: 'Share referral link',
    ctaUrl: referralUrl,
    footerNote: `We will send occasional product updates before launch. Founding slots are capped at the first ${foundingCap} confirmed members unless unlocked through referrals.`,
    unsubscribeUrl,
  });

  const text = [
    `You are confirmed on the Prisms waitlist: Member #${padded} (${tierLabel})`,
    '',
    perkSummary,
    '',
    `Your personal referral link: ${referralUrl}`,
    '',
    `We will send occasional product updates before launch. Founding slots are capped at the first ${foundingCap} confirmed members unless unlocked through referrals.`,
    '',
    `Unsubscribe: ${unsubscribeUrl}`,
  ].join('\n');

  return { subject, html, text };
}

export function renderLaunchInviteEmail(params: {
  signupNumber: number;
  perkTier: PerkTier;
  claimUrl: string;
  unsubscribeUrl: string;
}): { subject: string; html: string; text: string } {
  const { signupNumber, perkTier, claimUrl, unsubscribeUrl } = params;
  const padded = String(signupNumber).padStart(3, '0');
  const isFounding = perkTier === 'founding_500' || perkTier === 'founding_referral';
  const tierLabel = isFounding ? 'Founding Member' : 'Early Bird';

  const subject = `Prisms is live: claim your ${tierLabel} perk (#${padded})`;
  const html = wrapEmailLayout({
    preheader: 'Your early access invite and perk link are ready.',
    heading: `Prisms is ready for you, #${padded}`,
    bodyHtml: `
      <p style="margin:0 0 12px 0;">Thank you for waiting with us. Your <strong style="color:#0E1726;">${escapeHtml(tierLabel)}</strong> perk is ready to redeem.</p>
      <p style="margin:0 0 12px 0;">If you create your Prisms account with this same email address and verify it, your perk applies automatically. Using a different email? Use the personal claim button below after signing in.</p>
    `,
    ctaLabel: 'Claim your launch perk',
    ctaUrl: claimUrl,
    footerNote: 'This personal claim link can only be redeemed once.',
    unsubscribeUrl,
  });

  const text = [
    `Prisms is live: claim your ${tierLabel} perk (#${padded})`,
    '',
    `Your ${tierLabel} perk is ready to redeem.`,
    'Sign up with this same email address and verify it to apply your perk automatically.',
    'If you prefer to use a different email, open your personal claim link below after signing in:',
    '',
    claimUrl,
    '',
    'This claim link can only be redeemed once.',
    '',
    `Unsubscribe: ${unsubscribeUrl}`,
  ].join('\n');

  return { subject, html, text };
}
