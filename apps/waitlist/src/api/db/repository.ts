import type { PerkTier, PlatformInterest, WaitlistStatus } from './schema.js';

export interface WaitlistSignup {
  id: string;
  email: string;
  canonicalKey: string;
  status: WaitlistStatus;
  signupNumber: number | null;
  perkTier: PerkTier;
  referralCode: string;
  referredById: string | null;
  platformInterest: PlatformInterest | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  confirmTokenHash: string | null;
  confirmExpiresAt: Date | null;
  preferenceTokenHash: string | null;
  claimTokenHash: string | null;
  unsubscribeTokenHash: string;
  consentAt: Date | null;
  notifiedAt: Date | null;
  redeemedAt: Date | null;
  redeemedUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface WaitlistStats {
  foundingCap: number;
  confirmedCount: number;
  foundingRemaining: number;
}

export interface CreateOrRefreshPendingInput {
  id: string;
  email: string;
  canonicalKey: string;
  referralCode: string;
  referredByCode: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  confirmTokenHash: string;
  confirmExpiresAt: Date;
  preferenceTokenHash: string;
  unsubscribeTokenHash: string;
  now: Date;
}

export interface CreateOrRefreshPendingResult {
  outcome: 'created' | 'refreshed' | 'already_confirmed' | 'suppressed';
  signup: WaitlistSignup;
}

export type ConfirmResult =
  | {
      outcome: 'confirmed';
      signup: WaitlistSignup;
      confirmedReferrals: number;
      upgradedReferrer: boolean;
    }
  | {
      outcome: 'already_confirmed';
      signup: WaitlistSignup;
      confirmedReferrals: number;
    }
  | {
      outcome: 'expired';
    }
  | {
      outcome: 'invalid';
    };

export interface WaitlistRepository {
  getStats(foundingCap: number): Promise<WaitlistStats>;
  createOrRefreshPending(
    input: CreateOrRefreshPendingInput,
  ): Promise<CreateOrRefreshPendingResult>;
  findByEmail(email: string): Promise<WaitlistSignup | null>;
  refreshConfirmToken(
    id: string,
    confirmTokenHash: string,
    confirmExpiresAt: Date,
    unsubscribeTokenHash: string,
    now: Date,
  ): Promise<WaitlistSignup | null>;
  confirmByTokenHash(
    tokenHash: string,
    foundingCap: number,
    referralGoal: number,
    now: Date,
    welcomeUnsubscribeTokenHash?: string,
  ): Promise<ConfirmResult>;
  updatePlatformInterest(
    preferenceTokenHash: string,
    platform: PlatformInterest,
    now: Date,
  ): Promise<boolean>;
  unsubscribeByTokenHash(tokenHash: string, now: Date): Promise<boolean>;
  markStatusByEmail(
    email: string,
    status: 'bounced' | 'unsubscribed',
    now: Date,
  ): Promise<boolean>;
  countConfirmedReferrals(signupId: string): Promise<number>;
}
