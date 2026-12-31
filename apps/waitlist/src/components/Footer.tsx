import { ThresholdMark } from './ThresholdMark.js';

export function Footer() {
  return (
    <footer className="border-t border-floor bg-paper">
      <div className="mx-auto flex max-w-7xl flex-col items-start justify-between gap-4 px-4 py-8 sm:flex-row sm:items-center sm:px-6 lg:px-8">
        <div className="flex items-center gap-[9px] text-ink">
          <ThresholdMark size={22} variant="simple" tone="ink" />
          <span className="font-display text-[18px] font-normal tracking-[0.02em]">
            Prisms
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-6 text-sm text-dim">
          <a href="#product" className="hover:text-ink">
            Product
          </a>
          <a href="#perks" className="hover:text-ink">
            Perks
          </a>
          <a href="#faq" className="hover:text-ink">
            FAQ
          </a>
          <span className="text-xs text-dim">
            © 2026 Prisms. All rights reserved.
          </span>
        </div>
      </div>
    </footer>
  );
}
