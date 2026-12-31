export type PerkTier = 'founding_500' | 'founding_referral' | 'early_bird';
export type PlatformInterest = 'web' | 'desktop' | 'mobile' | 'all';

export interface WaitlistStats {
  foundingCap: number;
  confirmedCount: number;
  foundingRemaining: number;
  referralGoal: number;
}

export interface ConfirmResponse {
  ok: true;
  alreadyConfirmed: boolean;
  signupNumber: number;
  perkTier: PerkTier;
  referralCode: string;
  referralUrl: string;
  confirmedReferrals: number;
  referralGoal: number;
  platformInterest: PlatformInterest | null;
}

export interface SignupSuccessResponse {
  ok: true;
  message: string;
  preferenceToken?: string;
  devConfirmUrl?: string;
}

export const PLATFORM_OPTIONS: ReadonlyArray<{ value: PlatformInterest; label: string }> = [
  { value: 'web', label: 'Web' },
  { value: 'desktop', label: 'Desktop' },
  { value: 'mobile', label: 'Mobile' },
  { value: 'all', label: 'All platforms' },
];
