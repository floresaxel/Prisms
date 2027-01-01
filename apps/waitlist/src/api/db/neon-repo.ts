import { neon } from '@neondatabase/serverless';
import { and, countDistinct, eq, ne } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/neon-http';

import type {
  ConfirmResult,
  CreateOrRefreshPendingInput,
  CreateOrRefreshPendingResult,
  WaitlistRepository,
  WaitlistSignup,
  WaitlistStats,
} from './repository.js';
import { waitlistSignups, type PlatformInterest, type WaitlistSignupRow } from './schema.js';

function toDomain(row: WaitlistSignupRow): WaitlistSignup {
  return {
    id: row.id,
    email: row.email,
    canonicalKey: row.canonicalKey,
    status: row.status,
    signupNumber: row.signupNumber,
    perkTier: row.perkTier,
    referralCode: row.referralCode,
    referredById: row.referredById,
    platformInterest: row.platformInterest,
    utmSource: row.utmSource,
    utmMedium: row.utmMedium,
    utmCampaign: row.utmCampaign,
    confirmTokenHash: row.confirmTokenHash,
    confirmExpiresAt: row.confirmExpiresAt,
    preferenceTokenHash: row.preferenceTokenHash,
    claimTokenHash: row.claimTokenHash,
    unsubscribeTokenHash: row.unsubscribeTokenHash,
    consentAt: row.consentAt,
    notifiedAt: row.notifiedAt,
    redeemedAt: row.redeemedAt,
    redeemedUserId: row.redeemedUserId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Production Neon Postgres repository using HTTP queries (Cloudflare Workers compatible).
 */
export class NeonWaitlistRepository implements WaitlistRepository {
  private readonly rawSql: ReturnType<typeof neon>;
  private readonly db: ReturnType<typeof drizzle>;

  constructor(databaseUrl: string) {
    this.rawSql = neon(databaseUrl);
    this.db = drizzle(this.rawSql);
  }

  async getStats(foundingCap: number): Promise<WaitlistStats> {
    const rows = (await this.rawSql.query(
      `SELECT
        COUNT(*) FILTER (WHERE status = 'confirmed')::int AS confirmed_count,
        COUNT(*) FILTER (WHERE perk_tier = 'founding_500')::int AS founding_claimed
      FROM waitlist_signups`,
      [],
    )) as Array<{ confirmed_count?: number; founding_claimed?: number }>;

    const row = rows[0];
    const confirmedCount = Number(row?.confirmed_count ?? 0);
    const foundingClaimed = Number(row?.founding_claimed ?? 0);

    return {
      foundingCap,
      confirmedCount,
      foundingRemaining: Math.max(0, foundingCap - foundingClaimed),
    };
  }

  async createOrRefreshPending(
    input: CreateOrRefreshPendingInput,
  ): Promise<CreateOrRefreshPendingResult> {
    const handleExisting = async (existing: typeof waitlistSignups.$inferSelect): Promise<CreateOrRefreshPendingResult> => {
      if (existing.status === 'bounced') {
        return { outcome: 'suppressed', signup: toDomain(existing) };
      }
      if (existing.status === 'confirmed' || existing.signupNumber !== null) {
        return { outcome: 'already_confirmed', signup: toDomain(existing) };
      }

      const updatedRows = await this.db
        .update(waitlistSignups)
        .set({
          status: 'pending',
          confirmTokenHash: input.confirmTokenHash,
          confirmExpiresAt: input.confirmExpiresAt,
          preferenceTokenHash: input.preferenceTokenHash,
          unsubscribeTokenHash: input.unsubscribeTokenHash,
          utmSource: existing.utmSource ?? input.utmSource,
          utmMedium: existing.utmMedium ?? input.utmMedium,
          utmCampaign: existing.utmCampaign ?? input.utmCampaign,
          updatedAt: input.now,
        })
        .where(eq(waitlistSignups.id, existing.id))
        .returning();

      const updated = updatedRows[0] ?? existing;
      return { outcome: 'refreshed', signup: toDomain(updated) };
    };

    const existingRows = await this.db
      .select()
      .from(waitlistSignups)
      .where(eq(waitlistSignups.email, input.email))
      .limit(1);

    const existing = existingRows[0];
    if (existing) return handleExisting(existing);

    let referredById: string | null = null;
    if (input.referredByCode) {
      const normalizedCode = input.referredByCode.trim().toUpperCase();
      const referrerRows = await this.db
        .select({ id: waitlistSignups.id, canonicalKey: waitlistSignups.canonicalKey })
        .from(waitlistSignups)
        .where(eq(waitlistSignups.referralCode, normalizedCode))
        .limit(1);

      const referrer = referrerRows[0];
      if (referrer && referrer.canonicalKey !== input.canonicalKey) {
        referredById = referrer.id;
      }
    }

    let referralCode = input.referralCode;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const insertedRows = await this.db
          .insert(waitlistSignups)
          .values({
            id: input.id,
            email: input.email,
            canonicalKey: input.canonicalKey,
            status: 'pending',
            perkTier: 'early_bird',
            referralCode,
            referredById,
            utmSource: input.utmSource,
            utmMedium: input.utmMedium,
            utmCampaign: input.utmCampaign,
            confirmTokenHash: input.confirmTokenHash,
            confirmExpiresAt: input.confirmExpiresAt,
            preferenceTokenHash: input.preferenceTokenHash,
            unsubscribeTokenHash: input.unsubscribeTokenHash,
            createdAt: input.now,
            updatedAt: input.now,
          })
          .returning();

        const inserted = insertedRows[0];
        if (!inserted) throw new Error('Failed to insert waitlist signup.');
        return { outcome: 'created', signup: toDomain(inserted) };
      } catch (err) {
        const pgErr = err as { code?: string; cause?: { code?: string }; constraint?: string; causeConstraint?: string };
        const code = pgErr.code ?? pgErr.cause?.code;
        if (code !== '23505') throw err;
        const raced = await this.db
          .select()
          .from(waitlistSignups)
          .where(eq(waitlistSignups.email, input.email))
          .limit(1);
        if (raced[0]) return handleExisting(raced[0]);
        referralCode = `${input.referralCode.slice(0, 6)}${Math.floor(Math.random() * 90 + 10)}`;
      }
    }
    throw new Error('Failed to insert waitlist signup after retry.');
  }

  async findByEmail(email: string): Promise<WaitlistSignup | null> {
    const rows = await this.db
      .select()
      .from(waitlistSignups)
      .where(eq(waitlistSignups.email, email))
      .limit(1);
    return rows[0] ? toDomain(rows[0]) : null;
  }

  async refreshConfirmToken(
    id: string,
    confirmTokenHash: string,
    confirmExpiresAt: Date,
    unsubscribeTokenHash: string,
    now: Date,
  ): Promise<WaitlistSignup | null> {
    const rows = await this.db
      .update(waitlistSignups)
      .set({
        confirmTokenHash,
        confirmExpiresAt,
        unsubscribeTokenHash,
        updatedAt: now,
      })
      .where(and(eq(waitlistSignups.id, id), eq(waitlistSignups.status, 'pending')))
      .returning();

    return rows[0] ? toDomain(rows[0]) : null;
  }

  async confirmByTokenHash(
    tokenHash: string,
    foundingCap: number,
    referralGoal: number,
    now: Date,
    welcomeUnsubscribeTokenHash?: string,
  ): Promise<ConfirmResult> {
    // Atomic CTE serialized by an advisory transaction lock so concurrent confirmations
    // cannot double-grant Founding slots across canonical aliases or miss referral upgrades.
    const rows = (await this.rawSql.query(
      `WITH lock AS (
        SELECT pg_advisory_xact_lock(hashtext('waitlist_confirm_lock'))
      ),
      target AS (
        SELECT w.id, w.canonical_key, w.referred_by_id, w.status, w.confirm_expires_at
        FROM waitlist_signups w, lock
        WHERE w.confirm_token_hash = $1
        FOR UPDATE OF w
      ),
      eligible AS (
        SELECT
          t.id,
          t.canonical_key,
          t.referred_by_id,
          EXISTS (
            SELECT 1
            FROM waitlist_signups w2
            WHERE w2.canonical_key = t.canonical_key
              AND w2.id <> t.id
              AND w2.perk_tier IN ('founding_500', 'founding_referral')
          ) AS has_founding_alias,
          (SELECT COUNT(*)::int FROM waitlist_signups WHERE perk_tier = 'founding_500') AS founding_claimed,
          nextval('waitlist_confirmed_seq')::int AS seq_num
        FROM target t
        WHERE t.status = 'pending'
          AND t.confirm_expires_at IS NOT NULL
          AND t.confirm_expires_at >= $4
      ),
      updated AS (
        UPDATE waitlist_signups w
        SET
          status = 'confirmed',
          signup_number = e.seq_num,
          perk_tier = CASE
            WHEN NOT e.has_founding_alias AND e.founding_claimed < $2 THEN 'founding_500'
            ELSE 'early_bird'
          END,
          confirm_token_hash = NULL,
          confirm_expires_at = NULL,
          unsubscribe_token_hash = COALESCE($5, w.unsubscribe_token_hash),
          consent_at = $4,
          updated_at = $4
        FROM eligible e
        WHERE w.id = e.id
        RETURNING w.*
      ),
      upgraded_ref AS (
        UPDATE waitlist_signups r
        SET perk_tier = 'founding_referral', updated_at = $4
        FROM updated u
        WHERE u.referred_by_id = r.id
          AND r.status = 'confirmed'
          AND r.perk_tier = 'early_bird'
          AND r.canonical_key <> u.canonical_key
          AND NOT EXISTS (
            SELECT 1
            FROM waitlist_signups w3
            WHERE w3.canonical_key = r.canonical_key
              AND w3.id <> r.id
              AND w3.perk_tier IN ('founding_500', 'founding_referral')
          )
          AND (
            SELECT COUNT(DISTINCT ref.canonical_key)::int
            FROM waitlist_signups ref
            WHERE ref.referred_by_id = r.id
              AND ref.canonical_key <> r.canonical_key
              AND (ref.status = 'confirmed' OR ref.id = u.id)
          ) >= $3
        RETURNING r.id
      )
      SELECT
        u.id,
        u.email,
        u.canonical_key,
        u.status,
        u.signup_number,
        u.perk_tier,
        u.referral_code,
        u.referred_by_id,
        u.platform_interest,
        u.utm_source,
        u.utm_medium,
        u.utm_campaign,
        u.confirm_token_hash,
        u.confirm_expires_at,
        u.preference_token_hash,
        u.claim_token_hash,
        u.unsubscribe_token_hash,
        u.consent_at,
        u.notified_at,
        u.redeemed_at,
        u.redeemed_user_id,
        u.created_at,
        u.updated_at,
        EXISTS (SELECT 1 FROM upgraded_ref) AS upgraded_referrer
      FROM updated u`,
      [tokenHash, foundingCap, referralGoal, now.toISOString(), welcomeUnsubscribeTokenHash ?? null],
    )) as Array<Record<string, unknown>>;

    const updated = rows[0];
    if (!updated) {
      const existingRows = await this.db
        .select({
          status: waitlistSignups.status,
          confirmExpiresAt: waitlistSignups.confirmExpiresAt,
        })
        .from(waitlistSignups)
        .where(eq(waitlistSignups.confirmTokenHash, tokenHash))
        .limit(1);

      const existing = existingRows[0];
      if (!existing) {
        return { outcome: 'invalid' };
      }
      if (
        existing.status === 'pending' &&
        (!existing.confirmExpiresAt || existing.confirmExpiresAt.getTime() < now.getTime())
      ) {
        return { outcome: 'expired' };
      }
      return { outcome: 'invalid' };
    }

    const signup = mapSnakeRow(updated);
    const confirmedReferrals = await this.countConfirmedReferrals(signup.id);

    return {
      outcome: 'confirmed',
      signup,
      confirmedReferrals,
      upgradedReferrer: Boolean(updated.upgraded_referrer),
    };
  }

  async updatePlatformInterest(
    preferenceTokenHash: string,
    platform: PlatformInterest,
    now: Date,
  ): Promise<boolean> {
    const rows = await this.db
      .update(waitlistSignups)
      .set({ platformInterest: platform, updatedAt: now })
      .where(eq(waitlistSignups.preferenceTokenHash, preferenceTokenHash))
      .returning({ id: waitlistSignups.id });
    return rows.length > 0;
  }

  async unsubscribeByTokenHash(tokenHash: string, now: Date): Promise<boolean> {
    const rows = await this.db
      .update(waitlistSignups)
      .set({
        status: 'unsubscribed',
        confirmTokenHash: null,
        confirmExpiresAt: null,
        updatedAt: now,
      })
      .where(eq(waitlistSignups.unsubscribeTokenHash, tokenHash))
      .returning({ id: waitlistSignups.id });
    return rows.length > 0;
  }

  async markStatusByEmail(
    email: string,
    status: 'bounced' | 'unsubscribed',
    now: Date,
  ): Promise<boolean> {
    const rows = await this.db
      .update(waitlistSignups)
      .set({
        status,
        confirmTokenHash: null,
        confirmExpiresAt: null,
        updatedAt: now,
      })
      .where(eq(waitlistSignups.email, email))
      .returning({ id: waitlistSignups.id });
    return rows.length > 0;
  }

  async countConfirmedReferrals(signupId: string): Promise<number> {
    const ownerRows = await this.db
      .select({ canonicalKey: waitlistSignups.canonicalKey })
      .from(waitlistSignups)
      .where(eq(waitlistSignups.id, signupId))
      .limit(1);

    const owner = ownerRows[0];
    if (!owner) return 0;

    const result = await this.db
      .select({ count: countDistinct(waitlistSignups.canonicalKey) })
      .from(waitlistSignups)
      .where(
        and(
          eq(waitlistSignups.referredById, signupId),
          eq(waitlistSignups.status, 'confirmed'),
          ne(waitlistSignups.canonicalKey, owner.canonicalKey),
        ),
      );

    return Number(result[0]?.count ?? 0);
  }
}

function toDate(value: unknown): Date {
  if (value instanceof Date) return value;
  return new Date(String(value));
}

function toNullableDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  return toDate(value);
}

function mapSnakeRow(row: Record<string, unknown>): WaitlistSignup {
  return {
    id: String(row.id),
    email: String(row.email),
    canonicalKey: String(row.canonical_key),
    status: row.status as WaitlistSignup['status'],
    signupNumber: row.signup_number === null ? null : Number(row.signup_number),
    perkTier: row.perk_tier as WaitlistSignup['perkTier'],
    referralCode: String(row.referral_code),
    referredById: row.referred_by_id === null ? null : String(row.referred_by_id),
    platformInterest:
      row.platform_interest === null
        ? null
        : (String(row.platform_interest) as PlatformInterest),
    utmSource: row.utm_source === null ? null : String(row.utm_source),
    utmMedium: row.utm_medium === null ? null : String(row.utm_medium),
    utmCampaign: row.utm_campaign === null ? null : String(row.utm_campaign),
    confirmTokenHash: row.confirm_token_hash === null ? null : String(row.confirm_token_hash),
    confirmExpiresAt: toNullableDate(row.confirm_expires_at),
    preferenceTokenHash:
      row.preference_token_hash === null ? null : String(row.preference_token_hash),
    claimTokenHash: row.claim_token_hash === null ? null : String(row.claim_token_hash),
    unsubscribeTokenHash: String(row.unsubscribe_token_hash),
    consentAt: toNullableDate(row.consent_at),
    notifiedAt: toNullableDate(row.notified_at),
    redeemedAt: toNullableDate(row.redeemed_at),
    redeemedUserId: row.redeemed_user_id === null ? null : String(row.redeemed_user_id),
    createdAt: toDate(row.created_at),
    updatedAt: toDate(row.updated_at),
  };
}
