-- Atomic launch-day perk redemption queries for Prisms.
-- Run inside the production server after migrating waitlist_signups into Postgres.
-- Because of `redeemed_at IS NULL`, concurrent redemption attempts can never double-grant.

-- Path A: Automatic redemption when a Better Auth user verifies their email.
-- Bind: $1 = normalized verified email (lowercase, trimmed), $2 = user.id
UPDATE waitlist_signups
SET
  redeemed_at = now(),
  redeemed_user_id = $2,
  updated_at = now()
WHERE email = lower(trim($1))
  AND status IN ('confirmed', 'unsubscribed')
  AND signup_number IS NOT NULL
  AND redeemed_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM waitlist_signups WHERE redeemed_user_id = $2)
RETURNING id, signup_number, perk_tier, referral_code, redeemed_at;

-- Path B: Fallback claim link (for users signing up with Apple Hide My Email or an alternate email).
-- Bind: $1 = SHA-256 hex hash of the raw token from ?token=..., $2 = authenticated user.id
UPDATE waitlist_signups
SET
  redeemed_at = now(),
  redeemed_user_id = $2,
  claim_token_hash = NULL,
  updated_at = now()
WHERE claim_token_hash = $1
  AND status IN ('confirmed', 'unsubscribed')
  AND signup_number IS NOT NULL
  AND redeemed_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM waitlist_signups WHERE redeemed_user_id = $2)
RETURNING id, signup_number, perk_tier, referral_code, redeemed_at;
