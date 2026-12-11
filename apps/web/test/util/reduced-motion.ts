/**
 * Asks for less motion (`prefers-reduced-motion: reduce`), so a test about where
 * things end up doesn't have to wait for them to get there. Returns the undo.
 */
export function reduceMotion(): () => void {
  const before = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: query.includes('prefers-reduced-motion: reduce'),
    media: query,
    onchange: null,
    addListener: () => undefined,
    removeListener: () => undefined,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
  return () => {
    window.matchMedia = before;
  };
}
