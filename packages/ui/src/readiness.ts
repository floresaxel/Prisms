/**
 * Lightweight readiness gate for page & tab transitions: components inside a
 * `ReadinessScope` (screen-local queries, Suspense fallbacks, post-mount syncs)
 * hold the gate while loading so blur-in animations wait briefly until the
 * incoming content has settled instead of streaming elements top-to-bottom.
 */
import { createContext, createElement, useContext, useLayoutEffect, useSyncExternalStore, type ReactNode } from 'react';

export interface ReadinessGate {
  /** Acquire a hold token; the returned release function is idempotent. */
  hold(): () => void;
  /** Number of holds currently active. */
  pending(): number;
  /** Subscribe to hold-count changes (for React's useSyncExternalStore). */
  subscribe(listener: () => void): () => void;
  /** Resolve once `pending() === 0`, or after `maxWaitMs` so callers never hang. */
  whenReady(maxWaitMs: number): Promise<void>;
}

/** Create an isolated readiness gate for a swap container (page area or tab panel). */
export function createReadinessGate(): ReadinessGate {
  const holds = new Set<symbol>();
  const listeners = new Set<() => void>();
  const idleWaiters = new Set<() => void>();

  const notify = () => {
    for (const l of [...listeners]) l();
    if (holds.size === 0) {
      for (const w of [...idleWaiters]) {
        idleWaiters.delete(w);
        w();
      }
    }
  };

  return {
    hold() {
      const token = Symbol('hold');
      holds.add(token);
      notify();
      return () => {
        if (!holds.delete(token)) return;
        notify();
      };
    },
    pending: () => holds.size,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    whenReady(maxWaitMs) {
      if (holds.size === 0) return Promise.resolve();
      if (maxWaitMs <= 0) return Promise.resolve();
      return new Promise<void>((resolve) => {
        let done = false;
        let timer = 0;
        const finish = () => {
          if (done) return;
          done = true;
          if (timer) clearTimeout(timer);
          idleWaiters.delete(finish);
          resolve();
        };
        idleWaiters.add(finish);
        timer = setTimeout(finish, maxWaitMs) as unknown as number;
      });
    },
  };
}

const ReadinessContext = createContext<ReadinessGate | null>(null);

/** Provide a readiness gate to everything mounted inside a swappable page/panel. */
export function ReadinessProvider({ gate, children }: { gate: ReadinessGate; children: ReactNode }) {
  return createElement(ReadinessContext.Provider, { value: gate }, children);
}

/** Read the enclosing readiness gate, or null outside a ReadinessProvider. */
export function useReadinessGate(): ReadinessGate | null {
  return useContext(ReadinessContext);
}

/**
 * Signal that the calling component is still loading/settling while `busy` is
 * true. Registered in a layout effect so `flushSync(commit)` already observes it
 * before the browser paints or any swap settle check runs.
 */
export function useHoldReady(busy: boolean): void {
  const gate = useContext(ReadinessContext);
  useLayoutEffect(() => {
    if (!gate || !busy) return undefined;
    return gate.hold();
  }, [gate, busy]);
}

/** Reactive hold count for `gate` (used by boot reveal to wait on screen reads). */
export function useGatePending(gate: ReadinessGate): number {
  return useSyncExternalStore(gate.subscribe, gate.pending, gate.pending);
}
