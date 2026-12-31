import { ThresholdMark } from './ThresholdMark.js';

export interface HeaderProps {
  onJoinClick: () => void;
}

export function Header({ onJoinClick }: HeaderProps) {
  return (
    <header className="sticky top-0 z-40 h-16 border-b border-floor/70 bg-paper/90 backdrop-blur-md">
      <div className="mx-auto flex h-full max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <a
          href="#top"
          className="flex shrink-0 items-center gap-[9px] text-ink no-underline"
          aria-label="Prisms home"
        >
          <ThresholdMark size={24} variant="simple" tone="ink" />
          <span className="font-display text-[19px] font-normal tracking-[0.02em]">
            Prisms
          </span>
        </a>

        <nav className="hidden items-center gap-7 md:flex" aria-label="Primary">
          <a
            href="#product"
            className="whitespace-nowrap text-sm font-medium text-dim transition-colors hover:text-ink"
          >
            Product
          </a>
          <a
            href="#perks"
            className="whitespace-nowrap text-sm font-medium text-dim transition-colors hover:text-ink"
          >
            Perks
          </a>
          <a
            href="#faq"
            className="whitespace-nowrap text-sm font-medium text-dim transition-colors hover:text-ink"
          >
            FAQ
          </a>
        </nav>

        <button
          type="button"
          onClick={onJoinClick}
          className="inline-flex h-10 shrink-0 items-center justify-center whitespace-nowrap rounded-lg bg-accent px-4 text-sm font-semibold text-white transition-all hover:bg-accent-press active:scale-[0.98]"
        >
          Join waitlist
        </button>
      </div>
    </header>
  );
}
