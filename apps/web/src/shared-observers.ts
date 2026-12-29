/**
 * One ResizeObserver, one IntersectionObserver and one window `resize` listener for
 * every scrolling list on the page: each list used to bring its own set, and Tasks
 * can show dozens of lists at once. Each watched element keeps its own callbacks.
 *
 * What the browser reports in one go is handed out in one go too (`batch`), so a
 * page of lists can all be measured before any of them is written to.
 */

type Watchers<T> = Map<Element, Set<(entry: T) => void>>;

interface Shared<O, T> {
  /** The constructor it was made with: a test that swaps the global gets a new one. */
  ctor: unknown;
  observer: O;
  watchers: Watchers<T>;
}

let resizes: Shared<ResizeObserver, ResizeObserverEntry> | null = null;
let sights: Shared<IntersectionObserver, IntersectionObserverEntry> | null = null;

function handOut<T extends { target: Element }>(watchers: Watchers<T>, entries: readonly T[]): void {
  batch(() => {
    for (const e of entries) for (const fn of [...(watchers.get(e.target) ?? [])]) fn(e);
  });
}

function watch<O extends { observe(el: Element): void; unobserve(el: Element): void }, T>(shared: Shared<O, T>, el: Element, fn: (entry: T) => void): () => void {
  const { watchers, observer } = shared;
  let fns = watchers.get(el);
  if (!fns) watchers.set(el, (fns = new Set()));
  // observed again for a second watcher: each of them is owed the first report
  if (fns.size > 0) observer.unobserve(el);
  fns.add(fn);
  observer.observe(el);
  return () => {
    const mine = watchers.get(el);
    if (!mine?.delete(fn) || mine.size > 0) return;
    watchers.delete(el);
    observer.unobserve(el);
  };
}

/** Call `fn` when `el` changes size (and once to begin with). Does nothing where there is no ResizeObserver. */
export function watchSize(el: Element, fn: (entry: ResizeObserverEntry) => void): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {};
  if (resizes?.ctor !== ResizeObserver) {
    const watchers: Watchers<ResizeObserverEntry> = new Map();
    resizes = { ctor: ResizeObserver, watchers, observer: new ResizeObserver((entries) => handOut(watchers, entries)) };
  }
  return watch(resizes, el, fn);
}

/** How far off the window's edge a list counts as in view: its glass is ready when it scrolls in. */
const VIEW_MARGIN = '120px 0px';

/** Call `fn` when `el` comes into or leaves view (and once to begin with); null where there is no IntersectionObserver. */
export function watchView(el: Element, fn: (entry: IntersectionObserverEntry) => void): (() => void) | null {
  if (typeof IntersectionObserver === 'undefined') return null;
  if (sights?.ctor !== IntersectionObserver) {
    const watchers: Watchers<IntersectionObserverEntry> = new Map();
    sights = { ctor: IntersectionObserver, watchers, observer: new IntersectionObserver((entries) => handOut(watchers, entries), { rootMargin: VIEW_MARGIN }) };
  }
  return watch(sights, el, fn);
}

const windowFns = new Set<() => void>();
const onWindowResize = () => batch(() => [...windowFns].forEach((fn) => fn()));

/** Call `fn` when the window is resized. */
export function watchWindow(fn: () => void): () => void {
  if (windowFns.size === 0) window.addEventListener('resize', onWindowResize, { passive: true });
  windowFns.add(fn);
  return () => {
    windowFns.delete(fn);
    if (windowFns.size === 0) window.removeEventListener('resize', onWindowResize);
  };
}

// ── reads before writes ──

/** One list's work in a batch: `read` measures and hands back what to write (or null for nothing). */
export type Measured = () => (() => void) | null | undefined;

let open = 0;
let queued: Measured[] = [];

/** Run `fn`; whatever it (or anything it calls) hands to `measured` is measured together and written together at the end. */
export function batch(fn: () => void): void {
  open += 1;
  try {
    fn();
    // writing may queue more (a list that starts to scroll wants its glass): a pass of its own
    while (open === 1 && queued.length > 0) {
      const now = queued;
      queued = [];
      const writes = now.map((read) => read());
      for (const write of writes) write?.();
    }
  } finally {
    open -= 1;
  }
}

/** Measure, then write: with the others when a batch is open, else at once. */
export function measured(read: Measured): void {
  batch(() => queued.push(read));
}
let frame = 0;
const nextFrame = new Set<Measured>();

/** The same on the next frame, once however often it is asked for: every list's in one pass. Returns a cancel. */
export function measuredNextFrame(read: Measured): () => void {
  nextFrame.add(read);
  if (!frame) {
    frame = requestAnimationFrame(() => {
      frame = 0;
      const due = [...nextFrame];
      nextFrame.clear();
      batch(() => due.forEach(measured));
    });
  }
  return () => nextFrame.delete(read);
}

const soon = new Set<Measured>();

/** The same as soon as what is running now is done, still before anything is painted. Returns a cancel. */
export function measuredSoon(read: Measured): () => void {
  if (soon.size === 0) {
    queueMicrotask(() => {
      const due = [...soon];
      soon.clear();
      batch(() => due.forEach(measured));
    });
  }
  soon.add(read);
  return () => soon.delete(read);
}
