// Email normalization, canonical alias deduplication, and disposable domain filtering.

const GMAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com']);

const PLUS_TAG_DOMAINS = new Set([
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'proton.me',
  'protonmail.com',
  'pm.me',
  'fastmail.com',
  'fastmail.fm',
  'hey.com',
  'yahoo.com',
]);

const DISPOSABLE_DOMAINS = new Set([
  '10minutemail.com',
  '10minutemail.net',
  'dispostable.com',
  'emailondeck.com',
  'fakeinbox.com',
  'getairmail.com',
  'getnada.com',
  'guerrillamail.biz',
  'guerrillamail.com',
  'guerrillamail.de',
  'guerrillamail.info',
  'guerrillamail.net',
  'guerrillamail.org',
  'guerrillamailblock.com',
  'harakirimail.com',
  'inboxkitten.com',
  'mailcatch.com',
  'maildrop.cc',
  'mailinator.com',
  'mailinator.net',
  'mailnesia.com',
  'mintemail.com',
  'mohmal.com',
  'mytemp.email',
  'sharklasers.com',
  'spam4.me',
  'spamgourmet.com',
  'temp-mail.io',
  'temp-mail.org',
  'tempail.com',
  'tempmail.com',
  'tempmail.net',
  'tempmailo.com',
  'throwaway.email',
  'throwawaymail.com',
  'trashmail.com',
  'trashmail.de',
  'trashmail.net',
  'yopmail.com',
  'yopmail.fr',
  'yopmail.net',
]);

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

function splitEmail(email: string): { local: string; domain: string } | null {
  const normalized = normalizeEmail(email);
  const atIndex = normalized.lastIndexOf('@');
  if (atIndex <= 0 || atIndex === normalized.length - 1) {
    return null;
  }
  return {
    local: normalized.slice(0, atIndex),
    domain: normalized.slice(atIndex + 1),
  };
}

/**
 * Computes a deduplication key for perk slots and referral credit while keeping
 * the exact original email intact for delivery.
 */
export function computeCanonicalKey(rawEmail: string): string {
  const parts = splitEmail(rawEmail);
  if (!parts) return normalizeEmail(rawEmail);

  let { local, domain } = parts;

  if (GMAIL_DOMAINS.has(domain)) {
    const plusIndex = local.indexOf('+');
    if (plusIndex !== -1) {
      local = local.slice(0, plusIndex);
    }
    local = local.replace(/\./g, '');
    domain = 'gmail.com';
    return `${local}@${domain}`;
  }

  if (PLUS_TAG_DOMAINS.has(domain)) {
    const plusIndex = local.indexOf('+');
    if (plusIndex !== -1) {
      local = local.slice(0, plusIndex);
    }
  }

  return `${local}@${domain}`;
}

export function isDisposableEmail(rawEmail: string): boolean {
  const parts = splitEmail(rawEmail);
  if (!parts) return false;
  const domain = parts.domain;

  if (DISPOSABLE_DOMAINS.has(domain)) {
    return true;
  }

  for (const blocked of DISPOSABLE_DOMAINS) {
    if (domain.endsWith(`.${blocked}`)) {
      return true;
    }
  }

  return false;
}
