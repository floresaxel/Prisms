import { Check, ShareNetwork } from '@phosphor-icons/react';

import type { WaitlistStats } from '../lib/types.js';

export interface PerksSectionProps {
  stats: WaitlistStats | null;
  statsLoading: boolean;
}

const FOUNDING_PERKS = [
  'Numbered Founding Member profile badge',
  '50% lifetime discount on Prisms Pro',
  'Wave 1 early access invite before public release',
  'Priority feature voting on the product roadmap',
];

const EARLY_BIRD_PERKS = [
  '30% off your first year of Prisms Pro',
  'Wave 2 access immediately after Founding Members',
  'Automatic upgrade to Founding perks with 3 confirmed referrals',
];

export function PerksSection({ stats, statsLoading }: PerksSectionProps) {
  const foundingCap = stats?.foundingCap ?? 500;
  const referralGoal = stats?.referralGoal ?? 3;
  const foundingRemaining = stats?.foundingRemaining ?? null;

  return (
    <section
      id="perks"
      className="border-y border-floor bg-surface py-16 lg:py-24"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="max-w-2xl">
          <p className="font-mono text-[11px] font-medium uppercase tracking-[0.18em] text-blue-deep">
            Launch perks
          </p>
          <h2 className="mt-3 font-display text-3xl font-medium tracking-[-0.025em] text-ink sm:text-4xl">
            Early spots earn lasting perks.
          </h2>
          <p className="mt-3 text-base leading-relaxed text-dim">
            Your tier locks in the moment you confirm your email address.
          </p>
        </div>

        {/* Live Founding counter */}
        <div className="mt-8 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-floor bg-paper px-5 py-4">
          <div className="flex items-center gap-3">
            <span
              className="h-2.5 w-2.5 shrink-0 rounded-full bg-door"
              aria-hidden="true"
            />
            {statsLoading ? (
              <span
                className="inline-block h-5 w-52 animate-pulse rounded bg-floor"
                aria-label="Loading live Founding Member count"
              />
            ) : foundingRemaining !== null ? (
              <p className="text-sm font-medium text-ink">
                <span className="font-mono font-medium">
                  {foundingRemaining} of {foundingCap}
                </span>{' '}
                Founding Member spots remaining
              </p>
            ) : (
              <p className="text-sm font-medium text-ink">
                First <span className="font-mono font-medium">{foundingCap}</span> confirmed
                members receive Founding Member status
              </p>
            )}
          </div>

          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-dim">
            <ShareNetwork size={15} weight="duotone" aria-hidden="true" />
            Refer {referralGoal} confirmed friends to upgrade
          </span>
        </div>

        <div className="mt-6 grid grid-cols-1 gap-5 md:grid-cols-2">
          {/* Founding Member card */}
          <article className="flex flex-col rounded-xl border border-blue-border bg-blue-tint p-7">
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-display text-xl font-medium text-ink">
                Founding Member
              </h3>
              <span className="inline-flex items-center whitespace-nowrap rounded-full bg-accent px-2.5 py-1 font-mono text-xs font-medium text-white">
                #1 to #{foundingCap}
              </span>
            </div>
            <p className="mt-2 text-sm text-dim">
              Reserved for the first {foundingCap} confirmed sign-ups.
            </p>
            <ul className="mt-6 space-y-3 text-sm text-ink">
              {FOUNDING_PERKS.map((perk) => (
                <li key={perk} className="flex items-start gap-2.5">
                  <Check
                    size={16}
                    weight="bold"
                    className="mt-0.5 shrink-0 text-accent"
                    aria-hidden="true"
                  />
                  <span>{perk}</span>
                </li>
              ))}
            </ul>
          </article>

          {/* Early Bird card */}
          <article className="flex flex-col rounded-xl border border-floor bg-paper p-7">
            <div className="flex items-center justify-between gap-3">
              <h3 className="font-display text-xl font-medium text-ink">
                Early Bird
              </h3>
              <span className="inline-flex items-center whitespace-nowrap rounded-full border border-floor bg-surface px-2.5 py-1 font-mono text-xs font-medium text-ink">
                #{foundingCap + 1}+
              </span>
            </div>
            <p className="mt-2 text-sm text-dim">
              Guaranteed for every confirmed sign-up after Founding spots fill.
            </p>
            <ul className="mt-6 space-y-3 text-sm text-ink">
              {EARLY_BIRD_PERKS.map((perk) => (
                <li key={perk} className="flex items-start gap-2.5">
                  <Check
                    size={16}
                    weight="bold"
                    className="mt-0.5 shrink-0 text-ink"
                    aria-hidden="true"
                  />
                  <span>{perk}</span>
                </li>
              ))}
            </ul>
          </article>
        </div>

        <p className="mt-6 max-w-3xl text-sm text-dim">
          At launch, your perk applies automatically when you register and verify the
          same email address. Signing up with a different email later? Every launch
          invite also includes a single-use claim link.
        </p>
      </div>
    </section>
  );
}
