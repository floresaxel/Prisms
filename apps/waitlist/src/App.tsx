import { useCallback, useEffect, useRef, useState } from 'react';

import { CapabilitiesBento } from './components/CapabilitiesBento.js';
import { FaqSection } from './components/FaqSection.js';
import { FinalCta } from './components/FinalCta.js';
import { Footer } from './components/Footer.js';
import { Header } from './components/Header.js';
import { Hero } from './components/Hero.js';
import { PerksSection } from './components/PerksSection.js';
import { ProductShowcase } from './components/ProductShowcase.js';
import { StatusBanner } from './components/StatusBanner.js';
import type { WaitlistStats } from './lib/types.js';

export function App() {
  const emailInputRef = useRef<HTMLInputElement | null>(null);
  const [stats, setStats] = useState<WaitlistStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);

  const loadStats = useCallback(async () => {
    try {
      const response = await fetch('/api/waitlist/stats');
      if (!response.ok) return;
      const data = (await response.json()) as WaitlistStats;
      setStats(data);
    } catch {
      // Leave fallback copy visible if stats endpoint is temporarily unavailable.
    } finally {
      setStatsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStats();
  }, [loadStats]);

  const handleJoinClick = useCallback(() => {
    const target = document.getElementById('waitlist-form');
    target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    window.setTimeout(() => {
      emailInputRef.current?.focus({ preventScroll: true });
    }, 350);
  }, []);

  return (
    <div className="min-h-[100dvh] bg-paper text-ink">
      <Header onJoinClick={handleJoinClick} />
      <main>
        <StatusBanner onConfirmed={loadStats} />
        <Hero emailInputRef={emailInputRef} onSubmitted={loadStats} />
        <ProductShowcase />
        <CapabilitiesBento />
        <PerksSection stats={stats} statsLoading={statsLoading} />
        <FaqSection />
        <FinalCta onSubmitted={loadStats} />
      </main>
      <Footer />
    </div>
  );
}

export default App;
