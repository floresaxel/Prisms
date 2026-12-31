-- Prisms pre-launch waitlist and perk ledger schema.
-- Runs cleanly on Neon Postgres and standard PostgreSQL 16+.

CREATE SEQUENCE IF NOT EXISTS waitlist_confirmed_seq START 1;

CREATE TABLE IF NOT EXISTS waitlist_signups (
  id                     UUID PRIMARY KEY,
  email                  TEXT NOT NULL,
  canonical_key          TEXT NOT NULL,
  status                 TEXT NOT NULL DEFAULT 'pending',
  signup_number          INTEGER,
  perk_tier              TEXT NOT NULL DEFAULT 'early_bird',
  referral_code          TEXT NOT NULL,
  referred_by_id         UUID REFERENCES waitlist_signups(id) ON DELETE SET NULL,
  platform_interest      TEXT,
  utm_source             TEXT,
  utm_medium             TEXT,
  utm_campaign           TEXT,
  confirm_token_hash     TEXT,
  confirm_expires_at     TIMESTAMPTZ,
  preference_token_hash  TEXT,
  claim_token_hash       TEXT,
  unsubscribe_token_hash TEXT NOT NULL,
  consent_at             TIMESTAMPTZ,
  notified_at            TIMESTAMPTZ,
  redeemed_at            TIMESTAMPTZ,
  redeemed_user_id       TEXT,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT waitlist_signups_status_chk
    CHECK (status IN ('pending', 'confirmed', 'unsubscribed', 'bounced')),
  CONSTRAINT waitlist_signups_perk_tier_chk
    CHECK (perk_tier IN ('founding_500', 'founding_referral', 'early_bird')),
  CONSTRAINT waitlist_signups_platform_interest_chk
    CHECK (platform_interest IS NULL OR platform_interest IN ('web', 'desktop', 'mobile', 'all'))
);

CREATE UNIQUE INDEX IF NOT EXISTS waitlist_signups_email_uidx
  ON waitlist_signups (email);

CREATE UNIQUE INDEX IF NOT EXISTS waitlist_signups_signup_number_uidx
  ON waitlist_signups (signup_number)
  WHERE signup_number IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS waitlist_signups_referral_code_uidx
  ON waitlist_signups (referral_code);

CREATE UNIQUE INDEX IF NOT EXISTS waitlist_signups_unsubscribe_token_hash_uidx
  ON waitlist_signups (unsubscribe_token_hash);

CREATE INDEX IF NOT EXISTS waitlist_signups_canonical_key_idx
  ON waitlist_signups (canonical_key);

CREATE INDEX IF NOT EXISTS waitlist_signups_referred_by_id_idx
  ON waitlist_signups (referred_by_id)
  WHERE referred_by_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS waitlist_signups_status_idx
  ON waitlist_signups (status);

CREATE INDEX IF NOT EXISTS waitlist_signups_confirm_token_hash_idx
  ON waitlist_signups (confirm_token_hash)
  WHERE confirm_token_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS waitlist_signups_preference_token_hash_idx
  ON waitlist_signups (preference_token_hash)
  WHERE preference_token_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS waitlist_signups_claim_token_hash_idx
  ON waitlist_signups (claim_token_hash)
  WHERE claim_token_hash IS NOT NULL;
