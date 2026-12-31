import { motion, useReducedMotion } from 'motion/react';

import { WaitlistForm } from './WaitlistForm.js';

export interface HeroProps {
  emailInputRef: React.RefObject<HTMLInputElement | null>;
  onSubmitted: () => void;
}

export function Hero({ emailInputRef, onSubmitted }: HeroProps) {
  const reduceMotion = useReducedMotion();

  return (
    <section
      id="top"
      className="mx-auto max-w-7xl px-4 pb-16 pt-10 sm:px-6 lg:px-8 lg:pb-24 lg:pt-14"
    >
      <div className="grid grid-cols-1 items-center gap-10 lg:grid-cols-12 lg:gap-12">
        <motion.div
          className="space-y-6 lg:col-span-5"
          initial={reduceMotion ? false : { opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
        >
          <p className="font-mono text-[11px] font-medium uppercase tracking-[0.18em] text-blue-deep">
            Pre-release early access
          </p>

          <h1 className="font-display text-4xl font-medium leading-[1.06] tracking-[-0.03em] text-ink sm:text-5xl">
            Turn long-term visions into real hours.
          </h1>

          <p className="max-w-[46ch] text-base leading-relaxed text-dim">
            Connect visions, roadmaps, tasks, and your daily calendar in one fast,
            offline-ready workspace across every device.
          </p>

          <div className="pt-1">
            <WaitlistForm
              id="waitlist-form"
              inputRef={emailInputRef}
              onSubmitted={onSubmitted}
            />
          </div>
        </motion.div>

        <motion.div
          className="lg:col-span-7"
          initial={reduceMotion ? false : { opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.6, delay: 0.08, ease: [0.16, 1, 0.3, 1] }}
        >
          <div className="overflow-hidden rounded-xl border border-floor bg-surface shadow-[0_14px_40px_rgba(14,23,38,0.08)]">
            <img
              src="/screenshots/my-day.png"
              alt="Prisms My Day workspace showing prioritized tasks, focus timers, daily agenda rail, and habits"
              className="block h-auto w-full object-cover"
              loading="eager"
              decoding="async"
            />
          </div>
        </motion.div>
      </div>
    </section>
  );
}
