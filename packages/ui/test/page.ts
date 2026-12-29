/**
 * A page to mount hooks in. This package has no renderer of its own (react-dom draws it on the
 * web, React Native on the phone), so its tests borrow the web app's.
 */
import { createRequire } from 'node:module';

import type { ComponentType, ReactNode } from 'react';

const web = createRequire(new URL('../../../apps/web/package.json', import.meta.url));

interface Dom {
  window: { document: unknown; localStorage: Storage } & Record<string, unknown>;
}
const { JSDOM } = web('jsdom') as { JSDOM: new (html: string, options: { url: string }) => Dom };
const { window } = new JSDOM('<!doctype html><body></body>', { url: 'http://localhost/' });
for (const [name, value] of Object.entries({ window, document: window.document, localStorage: window.localStorage })) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}

interface Testing {
  render(ui: ReactNode): { rerender(ui: ReactNode): void; unmount(): void };
  renderHook<R, P>(hook: (props: P) => R, options?: { wrapper?: ComponentType<{ children: ReactNode }>; initialProps?: P; reactStrictMode?: boolean }): { result: { current: R }; rerender(props?: P): void; unmount(): void };
  act(run: () => void): void;
  cleanup(): void;
}
export const { render, renderHook, act, cleanup } = web('@testing-library/react') as Testing;