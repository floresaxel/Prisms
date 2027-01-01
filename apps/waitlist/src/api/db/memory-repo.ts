import type {
  ConfirmResult,
  CreateOrRefreshPendingInput,
  CreateOrRefreshPendingResult,
  WaitlistRepository,
  WaitlistSignup,
  WaitlistStats,
} from './repository.js';
import type { PlatformInterest } from './schema.js';

/**
 * In-memory WaitlistRepository enforcing the same invariants as NeonWaitlistRepository.
 * Used for unit/integration tests and zero-key local Vite development.
 */
export class MemoryWaitlistRepository implements WaitlistRepository {
  private readonly rowsById = new Map<string, WaitlistSignup>();
  private nextConfirmedNumber = 1;

  getAll(): WaitlistSignup[] {
    return Array.from(this.rowsById.values()).map((row) => ({ ...row }));
  }

  async getStats(foundingCap: number): Promise<WaitlistStats> {
    let confirmedCount = 0;
    let foundingClaimed = 0;

    for (const row of this.rowsById.values()) {
      if (row.status === 'confirmed') confirmedCount += 1;
      if (row.perkTier === 'founding_500') foundingClaimed += 1;
    }

    return {
      foundingCap,
      confirmedCount,
      foundingRemaining: Math.max(0, foundingCap - foundingClaimed),
    };
  }

  async createOrRefreshPending(
    input: CreateOrRefreshPendingInput,
  ): Promise<CreateOrRefreshPendingResult> {
    const existing = this.findByEmailSync(input.email);
    if (existing) {
      if (existing.status === 'bounced') {
        return { outcome: 'suppressed', signup: { ...existing } };
      }
      if (existing.status === 'confirmed' || existing.signupNumber !== null) {
        return { outcome: 'already_confirmed', signup: { ...existing } };
      }

      existing.status = 'pending';
      existing.confirmTokenHash = input.confirmTokenHash;
      existing.confirmExpiresAt = input.confirmExpiresAt;
      existing.preferenceTokenHash = input.preferenceTokenHash;
      existing.unsubscribeTokenHash = input.unsubscribeTokenHash;
      existing.updatedAt = input.now;
      if (input.utmSource && !existing.utmSource) existing.utmSource = input.utmSource;
      if (input.utmMedium && !existing.utmMedium) existing.utmMedium = input.utmMedium;
      if (input.utmCampaign && !existing.utmCampaign) existing.utmCampaign = input.utmCampaign;

      return { outcome: 'refreshed', signup: { ...existing } };
    }

    let referredById: string | null = null;
    if (input.referredByCode) {
      const normalizedCode = input.referredByCode.trim().toUpperCase();
      for (const candidate of this.rowsById.values()) {
        if (
          candidate.referralCode === normalizedCode &&
          candidate.canonicalKey !== input.canonicalKey
        ) {
          referredById = candidate.id;
          break;
        }
      }
    }

    const row: WaitlistSignup = {
      id: input.id,
      email: input.email,
      canonicalKey: input.canonicalKey,
      status: 'pending',
      signupNumber: null,
      perkTier: 'early_bird',
      referralCode: input.referralCode,
      referredById,
      platformInterest: null,
      utmSource: input.utmSource,
      utmMedium: input.utmMedium,
      utmCampaign: input.utmCampaign,
      confirmTokenHash: input.confirmTokenHash,
      confirmExpiresAt: input.confirmExpiresAt,
      preferenceTokenHash: input.preferenceTokenHash,
      claimTokenHash: null,
      unsubscribeTokenHash: input.unsubscribeTokenHash,
      consentAt: null,
      notifiedAt: null,
      redeemedAt: null,
      redeemedUserId: null,
      createdAt: input.now,
      updatedAt: input.now,
    };

    this.rowsById.set(row.id, row);
    return { outcome: 'created', signup: { ...row } };
  }

  async findByEmail(email: string): Promise<WaitlistSignup | null> {
    const found = this.findByEmailSync(email);
    return found ? { ...found } : null;
  }

  async refreshConfirmToken(
    id: string,
    confirmTokenHash: string,
    confirmExpiresAt: Date,
    unsubscribeTokenHash: string,
    now: Date,
  ): Promise<WaitlistSignup | null> {
    const row = this.rowsById.get(id);
    if (!row || row.status !== 'pending') return null;

    row.confirmTokenHash = confirmTokenHash;
    row.confirmExpiresAt = confirmExpiresAt;
    row.unsubscribeTokenHash = unsubscribeTokenHash;
    row.updatedAt = now;
    return { ...row };
  }

  async confirmByTokenHash(
    tokenHash: string,
    foundingCap: number,
    referralGoal: number,
    now: Date,
    welcomeUnsubscribeTokenHash?: string,
  ): Promise<ConfirmResult> {
    let target: WaitlistSignup | null = null;
    for (const row of this.rowsById.values()) {
      if (row.confirmTokenHash === tokenHash) {
        target = row;
        break;
      }
    }

    if (!target) {
      return { outcome: 'invalid' };
    }

    if (target.status === 'confirmed') {
      const confirmedReferrals = await this.countConfirmedReferrals(target.id);
      return { outcome: 'already_confirmed', signup: { ...target }, confirmedReferrals };
    }

    if (target.status !== 'pending') {
      return { outcome: 'invalid' };
    }

    if (!target.confirmExpiresAt || target.confirmExpiresAt.getTime() < now.getTime()) {
      return { outcome: 'expired' };
    }

    // Check if this canonical key already holds a Founding slot, and count claimed Founding 500 slots
    // so duplicate +alias confirmations never exhaust the cap.
    let canonicalHasFounding = false;
    let foundingClaimed = 0;
    for (const other of this.rowsById.values()) {
      if (other.perkTier === 'founding_500') foundingClaimed += 1;
      if (
        other.id !== target.id &&
        other.canonicalKey === target.canonicalKey &&
        (other.perkTier === 'founding_500' || other.perkTier === 'founding_referral')
      ) {
        canonicalHasFounding = true;
      }
    }

    const assignedNumber = this.nextConfirmedNumber;
    this.nextConfirmedNumber += 1;

    target.status = 'confirmed';
    target.signupNumber = assignedNumber;
    target.perkTier =
      !canonicalHasFounding && foundingClaimed < foundingCap ? 'founding_500' : 'early_bird';
    target.confirmTokenHash = null;
    target.confirmExpiresAt = null;
    if (welcomeUnsubscribeTokenHash) target.unsubscribeTokenHash = welcomeUnsubscribeTokenHash;
    target.consentAt = now;
    target.updatedAt = now;

    // Credit referrer if distinct canonical key and no alias already holds a Founding slot.
    let upgradedReferrer = false;
    if (target.referredById) {
      const referrer = this.rowsById.get(target.referredById);
      if (
        referrer &&
        referrer.status === 'confirmed' &&
        referrer.canonicalKey !== target.canonicalKey &&
        referrer.perkTier === 'early_bird'
      ) {
        let referrerAliasHasFounding = false;
        for (const other of this.rowsById.values()) {
          if (
            other.id !== referrer.id &&
            other.canonicalKey === referrer.canonicalKey &&
            (other.perkTier === 'founding_500' || other.perkTier === 'founding_referral')
          ) {
            referrerAliasHasFounding = true;
            break;
          }
        }
        if (!referrerAliasHasFounding) {
          const refCount = await this.countConfirmedReferrals(referrer.id);
          if (refCount >= referralGoal) {
            referrer.perkTier = 'founding_referral';
            referrer.updatedAt = now;
            upgradedReferrer = true;
          }
        }
      }
    }

    const confirmedReferrals = await this.countConfirmedReferrals(target.id);
    return {
      outcome: 'confirmed',
      signup: { ...target },
      confirmedReferrals,
      upgradedReferrer,
    };
  }

  async updatePlatformInterest(
    preferenceTokenHash: string,
    platform: PlatformInterest,
    now: Date,
  ): Promise<boolean> {
    for (const row of this.rowsById.values()) {
      if (row.preferenceTokenHash === preferenceTokenHash) {
        row.platformInterest = platform;
        row.updatedAt = now;
        return true;
      }
    }
    return false;
  }

  async unsubscribeByTokenHash(tokenHash: string, now: Date): Promise<boolean> {
    for (const row of this.rowsById.values()) {
      if (row.unsubscribeTokenHash === tokenHash) {
        row.status = 'unsubscribed';
        row.confirmTokenHash = null;
        row.confirmExpiresAt = null;
        row.updatedAt = now;
        return true;
      }
    }
    return false;
  }

  async markStatusByEmail(
    email: string,
    status: 'bounced' | 'unsubscribed',
    now: Date,
  ): Promise<boolean> {
    const row = this.findByEmailSync(email);
    if (!row) return false;
    row.status = status;
    row.confirmTokenHash = null;
    row.confirmExpiresAt = null;
    row.updatedAt = now;
    return true;
  }

  async countConfirmedReferrals(signupId: string): Promise<number> {
    const owner = this.rowsById.get(signupId);
    if (!owner) return 0;
    const distinctKeys = new Set<string>();
    for (const row of this.rowsById.values()) {
      if (
        row.referredById === signupId &&
        row.status === 'confirmed' &&
        row.canonicalKey !== owner.canonicalKey
      ) {
        distinctKeys.add(row.canonicalKey);
      }
    }
    return distinctKeys.size;
  }

  private findByEmailSync(email: string): WaitlistSignup | null {
    for (const row of this.rowsById.values()) {
      if (row.email === email) return row;
    }
    return null;
  }
}
