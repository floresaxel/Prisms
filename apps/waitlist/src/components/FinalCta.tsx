import { WaitlistForm } from './WaitlistForm.js';

export interface FinalCtaProps {
  onSubmitted: () => void;
}

export function FinalCta({ onSubmitted }: FinalCtaProps) {
  return (
    <section className="mx-auto max-w-7xl px-4 pb-20 sm:px-6 lg:px-8 lg:pb-24">
      <div className="grid grid-cols-1 items-center gap-8 rounded-xl border border-floor bg-surface p-8 sm:p-10 lg:grid-cols-12 lg:p-12">
        <div className="lg:col-span-6">
          <h2 className="font-display text-3xl font-medium tracking-[-0.025em] text-ink sm:text-4xl">
            Lock in your spot before release.
          </h2>
          <p className="mt-3 max-w-[46ch] text-base leading-relaxed text-dim">
            Occasional build updates before launch, your early access wave invite,
            and Founding Member perks reserved while spots remain.
          </p>
        </div>

        <div className="lg:col-span-6">
          <WaitlistForm id="waitlist-form-footer" onSubmitted={onSubmitted} />
        </div>
      </div>
    </section>
  );
}
