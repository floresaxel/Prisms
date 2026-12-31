import {
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';

export const WAITLIST_STATUSES = ['pending', 'confirmed', 'unsubscribed', 'bounced'] as const;
export type WaitlistStatus = (typeof WAITLIST_STATUSES)[number];

export const PERK_TIERS = ['founding_500', 'founding_referral', 'early_bird'] as const;
export type PerkTier = (typeof PERK_TIERS)[number];

export const PLATFORM_INTERESTS = ['web', 'desktop', 'mobile', 'all'] as const;
export type PlatformInterest = (typeof PLATFORM_INTERESTS)[number];

export const waitlistSignups = pgTable(
  'waitlist_signups',
  {
    id: uuid('id').primaryKey(),
    email: text('email').notNull(),
    canonicalKey: text('canonical_key').notNull(),
    status: text('status').$type<WaitlistStatus>().notNull().default('pending'),
    signupNumber: integer('signup_number'),
    perkTier: text('perk_tier').$type<PerkTier>().notNull().default('early_bird'),
    referralCode: text('referral_code').notNull(),
    referredById: uuid('referred_by_id').references((): AnyPgColumn => waitlistSignups.id, {
      onDelete: 'set null',
    }),
    platformInterest: text('platform_interest').$type<PlatformInterest>(),
    utmSource: text('utm_source'),
    utmMedium: text('utm_medium'),
    utmCampaign: text('utm_campaign'),
    confirmTokenHash: text('confirm_token_hash'),
    confirmExpiresAt: timestamp('confirm_expires_at', { withTimezone: true }),
    preferenceTokenHash: text('preference_token_hash'),
    claimTokenHash: text('claim_token_hash'),
    unsubscribeTokenHash: text('unsubscribe_token_hash').notNull(),
    consentAt: timestamp('consent_at', { withTimezone: true }),
    notifiedAt: timestamp('notified_at', { withTimezone: true }),
    redeemedAt: timestamp('redeemed_at', { withTimezone: true }),
    redeemedUserId: text('redeemed_user_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('waitlist_signups_email_uidx').on(table.email),
    uniqueIndex('waitlist_signups_signup_number_uidx').on(table.signupNumber),
    uniqueIndex('waitlist_signups_referral_code_uidx').on(table.referralCode),
    uniqueIndex('waitlist_signups_unsubscribe_token_hash_uidx').on(table.unsubscribeTokenHash),
    index('waitlist_signups_canonical_key_idx').on(table.canonicalKey),
    index('waitlist_signups_referred_by_id_idx').on(table.referredById),
    index('waitlist_signups_status_idx').on(table.status),
    index('waitlist_signups_confirm_token_hash_idx').on(table.confirmTokenHash),
    index('waitlist_signups_preference_token_hash_idx').on(table.preferenceTokenHash),
    index('waitlist_signups_claim_token_hash_idx').on(table.claimTokenHash),
  ],
);

export type WaitlistSignupRow = typeof waitlistSignups.$inferSelect;
export type NewWaitlistSignupRow = typeof waitlistSignups.$inferInsert;
