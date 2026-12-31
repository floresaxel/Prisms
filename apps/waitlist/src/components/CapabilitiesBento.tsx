import {
  ArrowsClockwise,
  Export,
  Lightning,
  Timer,
} from '@phosphor-icons/react';
import { motion, useReducedMotion } from 'motion/react';

export function CapabilitiesBento() {
  const reduceMotion = useReducedMotion();

  const itemTransition = (delay: number) => ({
    initial: reduceMotion ? false : { opacity: 0, y: 18 },
    whileInView: { opacity: 1, y: 0 },
    viewport: { once: true, amount: 0.2 },
    transition: { duration: 0.45, delay, ease: [0.16, 1, 0.3, 1] as const },
  });

  return (
    <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8 lg:py-24">
      <div className="max-w-2xl">
        <h2 className="font-display text-3xl font-medium tracking-[-0.025em] text-ink sm:text-4xl">
          Built to keep up with real work.
        </h2>
        <p className="mt-3 text-base leading-relaxed text-dim">
          Fast local interactions, automatic sync across your devices, and clear
          ownership of your records.
        </p>
      </div>

      <div className="mt-10 grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Cell 1: Surface white */}
        <motion.article
          {...itemTransition(0)}
          className="flex flex-col justify-between rounded-xl border border-floor bg-surface p-7 lg:col-span-7"
        >
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-surface-2 text-ink">
            <Lightning size={20} weight="duotone" aria-hidden="true" />
          </div>
          <div className="mt-8">
            <h3 className="font-display text-xl font-medium text-ink">
              Instant offline-first speed
            </h3>
            <p className="mt-2 max-w-[54ch] text-sm leading-relaxed text-dim">
              Every click reads and writes against a local database first. Check off
              tasks, reorder plans, and start timers with zero loading spinners, even
              on a flight.
            </p>
          </div>
        </motion.article>

        {/* Cell 2: Blue tint */}
        <motion.article
          {...itemTransition(0.05)}
          className="flex flex-col justify-between rounded-xl border border-blue-border bg-blue-tint p-7 lg:col-span-5"
        >
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-surface text-accent">
            <ArrowsClockwise size={20} weight="duotone" aria-hidden="true" />
          </div>
          <div className="mt-8">
            <h3 className="font-display text-xl font-medium text-ink">
              Seamless multi-device sync
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-dim">
              Edit on web, desktop, or mobile while disconnected. Changes reconcile
              automatically the moment you reconnect, without overwriting work.
            </p>
          </div>
        </motion.article>

        {/* Cell 3: Ink card for visual contrast */}
        <motion.article
          {...itemTransition(0.1)}
          className="flex flex-col justify-between rounded-xl border border-ink bg-ink p-7 text-white lg:col-span-5"
        >
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-white/10 text-[#4D82FF]">
            <Timer size={20} weight="duotone" aria-hidden="true" />
          </div>
          <div className="mt-8">
            <h3 className="font-display text-xl font-medium text-white">
              Split-focus timers &amp; smart agenda
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-white/75">
              Run concurrent timers across overlapping tasks with fair time splits.
              Fill open gaps on your day rail with work that actually fits.
            </p>
          </div>
        </motion.article>

        {/* Cell 4: Surface-2 muted */}
        <motion.article
          {...itemTransition(0.15)}
          className="flex flex-col justify-between rounded-xl border border-floor bg-surface-2 p-7 lg:col-span-7"
        >
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-surface text-ink">
            <Export size={20} weight="duotone" aria-hidden="true" />
          </div>
          <div className="mt-8">
            <h3 className="font-display text-xl font-medium text-ink">
              Portable, encrypted exports
            </h3>
            <p className="mt-2 max-w-[54ch] text-sm leading-relaxed text-dim">
              Your daily journal exports cleanly to plain Markdown. Full account
              backups export in a single versioned file protected with AES-256
              passphrase encryption.
            </p>
          </div>
        </motion.article>
      </div>
    </section>
  );
}
