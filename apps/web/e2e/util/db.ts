import type { BrowserContext, Page } from '@playwright/test';

/**
 * Have the app put its local database on `window.__db` in every page opened from here on.
 * Call it before the first `goto`: the app looks for this once, as it loads (App.tsx).
 */
export const exposeDb = (target: Page | BrowserContext): Promise<unknown> =>
  target.addInitScript(() => {
    (window as unknown as { __PRISMS_TEST__?: boolean }).__PRISMS_TEST__ = true;
  });
