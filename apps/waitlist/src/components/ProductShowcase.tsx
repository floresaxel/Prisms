import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import { useState } from 'react';

interface ShowcaseTab {
  id: 'vision' | 'roadmaps' | 'agenda' | 'habits';
  label: string;
  caption: string;
  src: string;
  alt: string;
}

const SHOWCASE_TABS: readonly ShowcaseTab[] = [
  {
    id: 'vision',
    label: 'Vision',
    caption:
      'See every goal hierarchy as a live icicle or sunburst chart, sized by open tasks or hours left.',
    src: '/screenshots/vision.png',
    alt: 'Prisms Vision screen displaying goal hierarchies with an interactive icicle breakdown',
  },
  {
    id: 'roadmaps',
    label: 'Roadmaps',
    caption:
      'Arrange projects, milestones, decisions, and outcomes on a canvas that reveals your critical path.',
    src: '/screenshots/roadmap-free.png',
    alt: 'Prisms Free flow Roadmap canvas linking projects, decision nodes, and outcome pentagons',
  },
  {
    id: 'agenda',
    label: 'Agenda',
    caption:
      'Schedule real hours alongside reserved time blocks, live running timers, and one-click gap filling.',
    src: '/screenshots/agenda.png',
    alt: 'Prisms Agenda calendar pairing the daily itinerary rail with a weekly time-blocked schedule',
  },
  {
    id: 'habits',
    label: 'Habits & Skills',
    caption:
      'Track streaks, recurring time quotas, and skill levels directly beside your consistency heatmap.',
    src: '/screenshots/habits.png',
    alt: 'Prisms Habits and Skills scoreboard with consistency heatmap and recurring practice cards',
  },
];

export function ProductShowcase() {
  const [activeId, setActiveId] = useState<ShowcaseTab['id']>('vision');
  const reduceMotion = useReducedMotion();
  const activeTab = SHOWCASE_TABS.find((tab) => tab.id === activeId) ?? SHOWCASE_TABS[0]!;

  return (
    <section
      id="product"
      className="border-y border-floor bg-surface py-16 lg:py-24"
    >
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
        <div className="max-w-2xl">
          <h2 className="font-display text-3xl font-medium tracking-[-0.025em] text-ink sm:text-4xl">
            Every layer stays connected.
          </h2>
          <p className="mt-3 text-base leading-relaxed text-dim">
            From multi-year direction down to this afternoon&apos;s focus block,
            nothing drifts out of sync.
          </p>
        </div>

        <div
          className="mt-8 flex flex-wrap gap-2"
          role="tablist"
          aria-label="Prisms workspace views"
        >
          {SHOWCASE_TABS.map((tab) => {
            const isActive = tab.id === activeId;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => setActiveId(tab.id)}
                className={`inline-flex h-10 items-center justify-center whitespace-nowrap rounded-lg border px-4 text-sm font-medium transition-colors ${
                  isActive
                    ? 'border-ink bg-ink text-white'
                    : 'border-floor bg-paper text-ink hover:border-ink/40'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div className="mt-6">
          <AnimatePresence mode="wait">
            <motion.div
              key={activeTab.id}
              initial={reduceMotion ? false : { opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduceMotion ? undefined : { opacity: 0, y: -6 }}
              transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
              className="space-y-4"
            >
              <div className="overflow-hidden rounded-xl border border-floor bg-paper shadow-[0_14px_40px_rgba(14,23,38,0.06)]">
                <img
                  src={activeTab.src}
                  alt={activeTab.alt}
                  className="block h-auto w-full object-cover"
                  loading="lazy"
                  decoding="async"
                />
              </div>
              <p className="max-w-2xl text-sm leading-relaxed text-dim">
                {activeTab.caption}
              </p>
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </section>
  );
}
