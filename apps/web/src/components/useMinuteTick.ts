import { useEffect, useState } from 'react';

/** Draws the component again each minute, for what it works out from the time while drawing. */
export function useMinuteTick(): void {
  const [, tick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);
}
