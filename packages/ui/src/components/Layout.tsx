/**
 * App shell v2 (web redesign W1 / D2): a grouped sidebar + a topbar. The topbar
 * owns the breadcrumb, a persistent HH:MM clock, a slot for the global running-
 * timer pill (D7), the sync chip, and the avatar. Layout is "dumb": every badge
 * count and status node is passed in from App — it only lays them out. The icon
 * sprite (W0) is mounted here once so `<Ic/>` works anywhere below.
 */
import { startTransition, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

import { Ic, IconSprite, type IconName } from './icons';
import { ThresholdMark } from './Mark';
import { PageActionsSlot, PageHeadSlot } from './PageHead';
import { fitTab, placeTab } from './topbar-tab';

export interface NavItemSpec {
  /** Stable semantic id — drives `data-testid="nav-<key>"` (e2e nav helper). */
  key: string;
  label: string;
  href: string;
  icon: IconName;
  /** Rendered only when a positive number is passed. */
  badge?: number;
  badgeTone?: 'default' | 'alert';
}

export interface NavGroupSpec {
  /** Uppercase section heading; omitted for the top ungrouped items. */
  label?: string;
  items: NavItemSpec[];
}

export interface BreadcrumbSpec {
  section: string;
  page: string;
}

export interface LayoutProps {
  brand?: string;
  /**
   * Where the brand mark goes when the sidebar is already open (the app's home —
   * My Day). Omit it and the mark stays inert there; on a RAIL it is a control
   * either way, because opening the sidebar is then the more useful thing it can
   * do. The destination's own nav label supplies the accessible name, so the two
   * cannot drift apart.
   */
  brandHref?: string;
  groups: NavGroupSpec[];
  /** Nav items pinned to the sidebar foot (e.g. Settings). */
  foot?: NavItemSpec[];
  /** Active href — the matching nav item is highlighted. */
  active: string;
  onNavigate?: (href: string) => void;
  /** The pointer or the focus has reached a nav item: it may be the next click (to fetch its screen ahead). */
  onIntent?: (href: string) => void;
  breadcrumb: BreadcrumbSpec;
  /** Sync chip content for the topbar (carries `data-testid="sync-state"`). */
  sync?: ReactNode;
  /** Global running-timer pill for the topbar (D7); absent when no timer runs. */
  timer?: ReactNode;
  /** Replaces the plain HH:MM clock (e.g. one that shows a chosen timezone). */
  clock?: ReactNode;
  user?: { name?: string; email: string };
  /** Extra sidebar-foot controls (sign-out, desktop-notify). */
  footer?: ReactNode;

  /** The page runs edge to edge under the top bar: no padding, no page scroll. */
  bleed?: boolean;
  /**
   * The sidebar and the top bar share one quiet ground and the page is a white
   * sheet set into it (the Journal, the Agenda). The page draws the sheet itself.
   */
  frame?: boolean;
  children: ReactNode;
}

/** Persistent HH:MM wall clock (1 s tick, tabular-nums) — D2. The app passes its
 *  own `clock` (timezone-aware, clickable); this plain one is the fallback. */
function NowClock() {
  const [label, setLabel] = useState(() => hhmm());
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    const tick = () => setLabel(hhmm());
    const first = setTimeout(() => {
      tick();
      interval = setInterval(tick, 60_000);
    }, 60_000 - (Date.now() % 60_000) + 50);
    return () => {
      clearTimeout(first);
      if (interval !== undefined) clearInterval(interval);
    };
  }, []);
  return (
    <div className="px-now-clock" title="Current time">
      <span>{label}</span>
    </div>
  );
}

function hhmm(): string {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function NavLink({ item, active, onNavigate, onIntent, rail }: { item: NavItemSpec; active: boolean; onNavigate?: (href: string) => void; onIntent?: (href: string) => void; rail: boolean }) {
  return (
    <a
      href={item.href}
      data-testid={`nav-${item.key}`}
      className={`px-navlink${active ? ' px-navlink--active' : ''}`}
      // A nav item is a place to go, not a thing to pick up. It is an anchor, so
      // the browser would otherwise let a press-and-move peel a URL off it —
      // which reads as the sidebar being reorderable, and looks like a bug when
      // dropping it does nothing.
      draggable={false}
      // collapsed, the label is gone — the native tooltip carries it instead.
      title={rail ? item.label : undefined}
      aria-label={rail ? item.label : undefined}
      onPointerEnter={onIntent && (() => onIntent(item.href))}
      onFocus={onIntent && (() => onIntent(item.href))}
      onClick={(e) => {
        if (onNavigate) {
          e.preventDefault();
          onNavigate(item.href);
        }
      }}
    >
      <Ic name={item.icon} />
      <span className="px-navlink-lbl">{item.label}</span>
      {item.badge != null && item.badge > 0 && (
        <span className={`px-nav-badge${item.badgeTone === 'alert' ? ' px-nav-badge--alert' : ''}`}>{item.badge}</span>
      )}
      {/* on the rail the count folds away with the label; a dot stands in for it */}
      {item.badge != null && item.badge > 0 && <i className="px-nav-dot" aria-hidden="true" />}
    </a>
  );
}

/** Retired: the collapse preference from when a chevron set it. Read once, as
 *  the starting pin for anyone who has no pin stored yet — never written. */
const RAIL_KEY = 'prisms.sidebar.collapsed';
const PIN_KEY = 'prisms.sidebar.pinned';
/** Below this the sidebar is a rail regardless of preference — a 211px nav on a
 *  narrow window costs more than it gives. */
const RAIL_FORCE_W = 900;
/**
 * How long the pointer must rest on one of the rail's tabs before the rail opens. The
 * icons are buttons in their own right: a pointer on its way to one, or pressing it,
 * must not set the sidebar off, and one that stays put is asking for the names.
 */
export const PEEK_DELAY_MS = 750;
/** The rail's width (theme.css `.px-sidebar-slot--rail`). */
const RAIL_W = 52;
/**
 * Where the icons' column starts for a pointer coming from the page: the icons end
 * at 34px, and this is just before them. From here to the rail's right border is the
 * EDGE, which a pointer working at the page's left side brushes without meaning to.
 */
export const RAIL_EDGE_X = 40;
/**
 * How long the pointer must stay on the edge, off the tabs, before the rail opens for
 * it anyway. (A tab's row reaches the border, so on one it is `PEEK_DELAY_MS` there too.)
 * Also the longest any stay on the rail waits, however many tabs it crosses.
 */
export const EDGE_DELAY_MS = 1300;

const readFlag = (key: string): boolean => {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false; // storage denied (private mode / desktop shell)
  }
};
/**
 * The pin as stored — or, for someone who has never touched it, whatever the
 * old chevron left behind: open unless they had collapsed it. A brand-new
 * user has neither, and gets the sidebar open.
 */
const readPinned = (): boolean => {
  try {
    const stored = localStorage.getItem(PIN_KEY);
    if (stored !== null) return stored === '1';
  } catch {
    return true;
  }
  return !readFlag(RAIL_KEY);
};
const writeFlag = (key: string, on: boolean): void => {
  try {
    localStorage.setItem(key, on ? '1' : '0');
  } catch {
    /* preference is best-effort */
  }
};

interface SidebarState {
  /** Rendered as the icons-only rail right now. */
  rail: boolean;
  /**
   * Holding only a rail's width in the layout — unpinned, forced, or folded by
   * the screen. Opened from here (a peek), the sidebar floats over the page.
   */
  railSlot: boolean;
  /** The window is too narrow for the full nav — no preference can win. */
  forced: boolean;
  /** Held open. Unpinned, the sidebar is a rail that peeks. */
  pinned: boolean;
  /** Open only because the pointer (or the keyboard) is on the rail. */
  peeking: boolean;
  /** Open only because the POINTER is on it: shuts (in CSS) the moment it leaves. */
  pointerPeek: boolean;
  /** A shut rail the pointer may open: CSS `:hover` opens its look once the wait is up. */
  hoverable: boolean;
  togglePin: () => void;
  /** A tab was pressed: a rail that is shut stays shut until the pointer has left it. */
  pressTab: () => void;
  /**
   * The pointer arrived or left (`at`: where the event says it is; none when it left
   * the window altogether).
   */
  setHovering: (on: boolean, at?: { x: number; y: number }) => void;
  setFocused: (on: boolean) => void;
  /** The sidebar itself, so the peek can check the pointer is really on it. */
  asideRef: RefObject<HTMLElement | null>;
}

/**
 * What the sidebar is doing, from two inputs that can disagree.
 *
 *  - `pinned` — the user's one switch, persisted. Pinned is expanded and stays
 *    that way; unpinned is the rail. There is no separate collapse button: the
 *    pin IS the collapse, so the two can never contradict each other.
 *  - `forced` — the window is too narrow, which overrules the pin.
 *
 * The pin holds on every screen, the roadmap canvas included.
 *
 * On top of those sits the PEEK: the pointer RESTING on the rail opens it
 * (`PEEK_DELAY_MS`, or `EDGE_DELAY_MS` on the strip between the icons and the right
 * border, off the tabs), and leaving closes it again. Reaching an icon and pressing it
 * is not resting: the tab opens its page and the rail stays shut, for as many tabs as
 * are pressed, until the pointer has left and come back.
 *
 * Focus peeks too, and WITHOUT the delay: a keyboard has no way to rest on
 * anything, and with no button to tab to, a delayed focus-peek would leave the
 * rail permanently shut for anyone not using a mouse.
 */
function useSidebar(): SidebarState {
  const [pinned, setPinned] = useState(readPinned);
  const [forced, setForced] = useState(() => window.innerWidth < RAIL_FORCE_W);
  const [hovering, setHovering] = useState(false);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    const onResize = () => setForced(window.innerWidth < RAIL_FORCE_W);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  /**
   * Is the keyboard driving? A press focuses whatever it lands on, so focus
   * alone cannot mean "a keyboard arrived here" — clicking the pin, or a nav
   * link, would otherwise hold the peek open long after the pointer had left.
   * Tab says yes, the next press says no. (`:focus-visible` decides exactly
   * this and decides it better, but it answers "no" to programmatic focus in
   * both jsdom and a driven browser, so the behaviour could not be tested.)
   */
  const [keyNav, setKeyNav] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Tab') setKeyNav((v) => (v ? v : true));
    };
    const onPress = () => setKeyNav((v) => (v ? false : v));
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('mousedown', onPress, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('mousedown', onPress, true);
    };
  }, []);

  // Only a sidebar that is actually shut has anything to open.
  const shut = !pinned;
  const openable = shut && !forced;
  const waiting = hovering && openable;
  /**
   * May the pointer open it? Not straight after unpinning, nor after pressing a tab on
   * the shut rail: the pointer is still on the sidebar then, and would open it under
   * the cursor. Leaving re-arms it, as the next entry is a real one.
   */
  const [armed, setArmed] = useState(true);
  const armedRef = useRef(armed);
  armedRef.current = armed;
  /**
   * Where the pointer last really was. `mouseenter` is not proof of arrival:
   * when something under a still pointer unmounts (the pin, as it unpins), the
   * browser reports a fresh entry from nowhere, and once the sidebar has shrunk
   * out from under the pointer no leave ever follows. So the pointer's real
   * position has the last word: the peek asks where it is before it opens, and
   * a real move anywhere off the sidebar counts as leaving, leave event or not.
   */
  const asideRef = useRef<HTMLElement>(null);
  const lastPointer = useRef<{ x: number; y: number } | null>(null);
  /** `hovering` as last set, ahead of the background render that brings the state itself. */
  const hoveringRef = useRef(false);
  const hover = (on: boolean) => {
    hoveringRef.current = on;
    startTransition(() => setHovering(on));
  };
  /** Is the pointer (where it last really was) off the sidebar? Unknown counts as on. */
  const pointerOff = (): boolean => {
    const at = lastPointer.current;
    const box = asideRef.current?.getBoundingClientRect();
    return !!at && !!box && box.width > 0 && (at.x < box.left || at.x >= box.right || at.y < box.top || at.y >= box.bottom);
  };
  const openableRef = useRef(openable);
  openableRef.current = openable;
  /** What the pointer rests on: one tab (or the brand mark), the icons' column between them, or the edge. */
  type Spot = Element | 'icons' | 'edge';
  /** The wait of a pointer resting on the shut rail; null when it is not there. */
  const restWait = useRef<{ timer: ReturnType<typeof setTimeout>; since: number; spot: Spot } | null>(null);
  const spotOf = (target: EventTarget | null): Spot => {
    const tab = target instanceof Element ? target.closest('.px-navlink, [data-brand-mark]') : null;
    if (tab) return tab;
    const at = lastPointer.current;
    const box = asideRef.current?.getBoundingClientRect();
    return at && box && box.width > 0 && at.x - box.left > RAIL_EDGE_X ? 'edge' : 'icons';
  };
  /**
   * Is it drawn as the rail? Wider than one (a pixel's slack for a zoomed window) it is
   * open for the keyboard, or still folding shut.
   */
  const folded = (): boolean => (asideRef.current?.getBoundingClientRect().width ?? 0) <= RAIL_W + 1;
  const endRestWait = () => {
    if (restWait.current !== null) clearTimeout(restWait.current.timer);
    restWait.current = null;
    asideRef.current?.removeAttribute('data-wait');
  };
  /**
   * The pointer is on the sidebar for real. On the shut rail that starts a wait, and
   * only resting opens it; back on one still folding shut, it opens again at once.
   */
  const arrive = (target: EventTarget | null) => {
    if (openableRef.current && folded()) {
      const spot = spotOf(target);
      const was = restWait.current;
      if (was !== null && was.spot === spot) return;
      if (was !== null) clearTimeout(was.timer);
      // each tab starts its own shorter wait; the whole stay's wait runs on underneath
      const now = Date.now();
      const since = was?.since ?? now;
      const left = Math.max(0, since + EDGE_DELAY_MS - now);
      // straight on the element, not through a render: the CSS `:hover` look would
      // otherwise open for the frames before React caught up
      asideRef.current?.setAttribute('data-wait', '');
      const timer = setTimeout(() => {
        endRestWait();
        if (!pointerOff()) hover(true);
      }, spot === 'edge' ? left : Math.min(left, PEEK_DELAY_MS));
      restWait.current = { timer, since, spot };
      return;
    }
    endRestWait();
    hover(true);
  };
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      lastPointer.current = { x: e.clientX, y: e.clientY };
      if (restWait.current !== null) {
        if (pointerOff()) endRestWait();
        else arrive(e.target); // still on the same spot: the wait runs on
      }
      if (hoveringRef.current && pointerOff()) hover(false);
      if (!armedRef.current && pointerOff()) setArmed(true);
    };
    window.addEventListener('mousemove', onMove, { capture: true, passive: true });
    return () => {
      window.removeEventListener('mousemove', onMove, true);
      endRestWait();
    };
    // reads only refs, so one listener for the sidebar's life
  }, []);
  // The pointer peek is "the pointer has rested on a shut rail" (an entry from nowhere is
  // turned away as it arrives, below; a real one waits in `arrive`). Its LOOK is CSS
  // `:hover`, so it opens as the wait ends and shuts in the pointer's own frame; this
  // state, rendered in the background (a transition, never holding up a frame), brings
  // the pin and the rest.
  const peeking = waiting;

  // the pointer waits its turn; the keyboard does not
  const keyPeek = focused && keyNav && openable;
  const peek = peeking || keyPeek;

  return {
    rail: forced || (shut && !peek),
    railSlot: forced || shut,
    forced,
    pinned,
    peeking: peek,
    pointerPeek: peeking && !keyPeek,
    hoverable: openable && armed,
    togglePin: () => {
      setPinned(!pinned);
      writeFlag(PIN_KEY, !pinned);
      // Unpinning is the collapse, and the pin is ON the sidebar, so it always
      // happens with the pointer resting there — the peek would open it again a
      // beat later and make the button look broken. The click counts as
      // leaving; the next real entry re-arms it. Focus goes with it: the pin is
      // about to unmount, which fires no blur to clear it.
      if (pinned) {
        endRestWait();
        hoveringRef.current = false;
        setHovering(false);
        setFocused(false);
        setArmed(false);
      }
    },
    pressTab: () => {
      // open already (rested on, or for the keyboard): it stays as it is
      if (!openableRef.current || hoveringRef.current || !folded()) return;
      endRestWait();
      setArmed(false);
    },
    setHovering: (on: boolean, at?: { x: number; y: number }) => {
      if (on) {
        // Straight after unpinning or pressing a tab, an entry is the browser re-reporting
        // a pointer that never left (the pin unmounted under it, or the page switch below
        // ended): it is not an arrival.
        if (!armedRef.current) return;
        // `mouseenter` comes BEFORE the `mousemove` that brought the pointer here, so the
        // last recorded position is where it came FROM: take where this event says it is.
        if (at) lastPointer.current = at;
        if (pointerOff()) return; // an entry from nowhere: it was never really here
        if (hoveringRef.current) return; // …or it never left (see below)
        // the entry names no tab; the move that comes with it does
        arrive(null);
        return;
      }
      // A page switch is a View Transition, which captures the sidebar: while it plays the
      // browser reports the pointer as gone, and as back when it ends, though it never
      // moved. Only a leave that ends somewhere off the sidebar is one.
      if (at) {
        lastPointer.current = at;
        if (!pointerOff()) return;
      }
      endRestWait();
      hover(false);
      setArmed(true); // a real leave: the next entry may open it
    },
    setFocused,
    asideRef,
  };
}

/**
 * The nav hides its scroll bar, so it says "there is more this way" itself: the
 * edge with more behind it fades into the sidebar's colour. Sets `--px-fade-top`
 * / `--px-fade-bot` (a length, or 0 when that end is reached) straight on the
 * element — a scroll handler re-rendering React would be far too heavy.
 */
function useScrollFade(deps: readonly unknown[]) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    let lastTop: boolean | null = null;
    let lastBot: boolean | null = null;
    const update = () => {
      const top = el.scrollTop > 1;
      const bot = el.scrollTop + el.clientHeight < el.scrollHeight - 1;
      if (top !== lastTop) {
        lastTop = top;
        el.style.setProperty('--px-fade-top', top ? '44px' : '0px');
      }
      if (bot !== lastBot) {
        lastBot = bot;
        el.style.setProperty('--px-fade-bot', bot ? '44px' : '0px');
      }
    };
    update();
    el.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update, { passive: true });
    // content height changes (groups, labels wrapping) and the sidebar's own
    // box (window resized, rail ↔ open) both move the answer
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    if (ro) {
      ro.observe(el);
      for (const child of Array.from(el.children)) ro.observe(child);
    }
    return () => {
      el.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      ro?.disconnect();
    };
    // `deps` is the caller's list on purpose: what re-arms the observers is what
    // the nav is made of (its groups, rail vs open), not this closure's contents.
  }, deps);
  return ref;
}

/**
 * Keep the running-timer tab in the middle of the bar, clear of the title row
 * on its left and the controls on its right (`placeTab`). Measured whenever any
 * of them changes size or content; the result is two CSS variables on the bar —
 * where the tab sits (it glides there on a transition) and how wide the title
 * row may be before it gives way with an ellipsis.
 */
function useTabPlacement(
  barRef: RefObject<HTMLElement | null>,
  midRef: RefObject<HTMLElement | null>,
  rightRef: RefObject<HTMLElement | null>,
  headSlot: HTMLElement | null,
) {
  useLayoutEffect(() => {
    const bar = barRef.current;
    const mid = midRef.current;
    const right = rightRef.current;
    if (!bar || !mid || !right || typeof ResizeObserver === 'undefined') return;
    let raf = 0;
    let settle = 0;
    /** The bar's width at the last placement: a change means the layout itself is moving (sidebar, window). */
    let barW = -1;
    let glide: Animation | null = null;
    /** The last target: a glide starts only when it changes, so frames of the same move never restart it. */
    let lastTo = NaN;
    const barMoved = () => barW >= 0 && Math.abs(bar.clientWidth - barW) > 0.5;
    /**
     * How a move is shown, matched to whatever moved it so the tab never trails:
     * - track: the bar is resizing (the sidebar opening or closing, the window) —
     *   placed in the same frame, no easing of its own, so it rides that motion exactly;
     * - page: a new page's title row — glides on the page's entrance (`px-page-in`);
     * - tab: the tab's own width — glides on the tab's width transition.
     */
    type Motion = 'track' | 'page' | 'tab';
    const TIMING: Record<Exclude<Motion, 'track'>, { ms: number; easing: string }> = {
      page: { ms: 165, easing: 'ease-out' },
      tab: { ms: 260, easing: 'cubic-bezier(0.4, 0, 0.2, 1)' },
    };
    const still = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
    /** Kept clear either side of the tab: its 20px flare (theme.css `--px-tab-rw`) plus breathing room. */
    const GAP = 28;
    /** "Clock out" as its icon alone (theme.css `[data-tab-tight] .px-timer-stop`): 11px icon + 2 × 7px padding + border. */
    const STOP_ICON_ONLY_PX = 27;
    /** The task name's own cap (theme.css `.px-topbar .px-timer-pill-task`). */
    const TASK_CAP_PX = 180;
    // Lifted for a read. NOT the task name's cut: its max-width animates, so
    // lifting it would set it moving; its natural width is read from its text.
    const unfit = () => {
      bar.removeAttribute('data-tab-tight');
      bar.style.removeProperty('--px-head-max');
    };
    const clear = () => {
      unfit();
      bar.style.removeProperty('--px-tab-task-max');
      bar.removeAttribute('data-tab');
      bar.removeAttribute('data-tab-motion');
      bar.style.removeProperty('--px-tab-x');
      glide?.cancel();
      glide = null;
      barW = -1;
      lastTo = NaN;
    };
    const run = (motion: Motion = 'tab') => {
      cancelAnimationFrame(raf);
      raf = 0;
      const tab = mid.firstElementChild as HTMLElement | null;
      if (!tab) return clear();
      // Everything is read at its NATURAL size — the cuts of the last placement
      // lifted for the one read — so the result never depends on itself.
      unfit();
      const b = bar.getBoundingClientRect();
      const cs = getComputedStyle(bar);
      const start = parseFloat(cs.paddingLeft) || 0;
      const end = bar.clientWidth - (parseFloat(cs.paddingRight) || 0);
      const rel = (el: Element) => el.getBoundingClientRect().right - b.left;
      const left = (headSlot?.firstElementChild ?? bar.querySelector('.px-crumb')) as HTMLElement | null;
      let leftEnd = start;
      let leftMin = start;
      if (left) {
        const was = left.style.width;
        left.style.width = 'max-content';
        leftEnd = left.getBoundingClientRect().left - b.left + left.offsetWidth;
        const title = left.querySelector('h1');
        leftMin = title ? rel(title) : start;
        left.style.width = was;
      }
      const rightStart = right.getBoundingClientRect().left - b.left;
      const inner = tab.querySelector('.px-pill-inner:not(.px-pill-ghost)') as HTMLElement | null;
      const task = inner?.querySelector('.px-timer-pill-task') as HTMLElement | null;
      const stop = inner?.querySelector('.px-timer-stop') as HTMLElement | null;
      // fractional widths throughout: offsetWidth rounds, and mixing a rounded inner with a
      // rounded task flipped the cut by 1px every frame — the tab's edge never settled
      const taskNow = task ? task.getBoundingClientRect().width : 0;
      const taskFull = task ? Math.min(TASK_CAP_PX, task.scrollWidth) : 0;
      const parts = {
        natural: (inner ? inner.getBoundingClientRect().width + 3 /* the tab's side borders */ : tab.getBoundingClientRect().width) - taskNow + taskFull,
        task: taskFull,
        stopSaving: stop ? Math.max(0, stop.offsetWidth - STOP_ICON_ONLY_PX) : 0,
      };
      // The page's information outranks the tab's: the tab gives up its own width
      // to fit beside the WHOLE title row first, and only when even its smallest
      // form cannot does the information give way (never the page's title).
      const besideAll = rightStart - GAP - (leftEnd + GAP);
      const whole = fitTab({ ...parts, room: besideAll });
      // not even its smallest form fits beside everything: take the smallest form,
      // so the information keeps all the room there is
      const fit = whole.width <= besideAll ? whole : fitTab({ ...parts, room: -Infinity });
      if (fit.taskMax !== null) bar.style.setProperty('--px-tab-task-max', `${fit.taskMax}px`);
      else bar.style.removeProperty('--px-tab-task-max');
      if (fit.tight) bar.setAttribute('data-tab-tight', '');
      // centred on the WINDOW, not the bar: the bar starts after the sidebar, but its row runs
      // the whole width (the sidebar's header sits in it), so the bar's middle reads as off to the right
      const middle = document.documentElement.clientWidth / 2 - b.left;
      const { x, leftMax } = placeTab({ start, end, leftEnd, leftMin, rightStart, tab: fit.width, gap: GAP, middle });
      const to = Math.round(x);
      const placed = bar.hasAttribute('data-tab');
      // where the tab is SEEN now, mid-glide included, so a new glide starts from there
      const from = placed ? mid.getBoundingClientRect().left - b.left : to;
      if (barMoved()) motion = 'track';
      barW = bar.clientWidth;
      const retarget = to !== lastTo;
      lastTo = to;
      if (motion === 'track' || retarget) {
        glide?.cancel();
        glide = null;
      }
      bar.style.setProperty('--px-tab-x', `${to}px`);
      if (placed && retarget && motion !== 'track' && Math.abs(from - to) > 0.5 && !still()) {
        const { ms, easing } = TIMING[motion];
        glide = mid.animate([{ transform: `translateX(${from - to}px)` }, { transform: 'none' }], { duration: ms, easing });
        // the tab's width (and its task name's cut) move on the same clock as its glide
        bar.setAttribute('data-tab-motion', motion);
        clearTimeout(settle);
        settle = window.setTimeout(() => bar.removeAttribute('data-tab-motion'), ms + 40);
      }
      // rounded UP (+1): a fraction of a pixel short is enough to set off the ellipsis; the gap absorbs it
      bar.style.setProperty('--px-head-max', `${Math.ceil(leftMax) + 1}px`);
      // the first placement lands where it is; only later moves glide
      if (!placed) {
        bar.setAttribute('data-tab', '');
        // entering: the tab takes its fitted width at once (it is still a sliver of height),
        // so it grows down at its final size instead of appearing wide and shrinking after
        bar.setAttribute('data-tab-motion', 'enter');
        clearTimeout(settle);
        settle = window.setTimeout(() => bar.removeAttribute('data-tab-motion'), TIMING.tab.ms + 60);
      }
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(() => run('tab'));
    };
    // ResizeObserver and MutationObserver both report before the frame paints, so
    // placing right there puts the tab where the layout is in THAT frame — not one late.
    // Only the bar's own resize runs here (the shallowest box, so the boxes this run
    // resizes are deeper and still report this frame); the rest wait for the next.
    const ro = new ResizeObserver((entries) => {
      if (entries.some((e) => e.target === bar) && barMoved()) run('track');
      else schedule();
    });
    const watch = () => {
      ro.disconnect();
      for (const el of [bar, right, mid, mid.firstElementChild, headSlot?.firstElementChild]) if (el) ro.observe(el);
    };
    // content changes that do not resize the observed boxes (a title row swapped, the timer arriving)
    const mo = new MutationObserver((records) => {
      watch();
      run(records.some((r) => r.target !== mid) ? 'page' : 'tab');
    });
    mo.observe(mid, { childList: true });
    if (headSlot) mo.observe(headSlot, { childList: true, subtree: true, characterData: true });
    watch();
    run();
    return () => {
      ro.disconnect();
      mo.disconnect();
      cancelAnimationFrame(raf);
      clearTimeout(settle);
      clear();
    };
  }, [barRef, midRef, rightRef, headSlot]);
}

/** The slide's id, so a second toggle mid-slide can pick up from where the page is. */
const RAIL_SLIDE_ID = 'px-rail-slide';

/**
 * A CSS time in milliseconds. A custom property hands back what the stylesheet
 * says, and the production build's minifier rewrites `160ms` as `.16s`.
 */
function cssTimeMs(value: string, fallback: number): number {
  const m = /^\s*(\d*\.?\d+)\s*(ms|s)\s*$/i.exec(value);
  if (!m) return fallback;
  const n = parseFloat(m[1]!);
  return m[2]!.toLowerCase() === 's' ? n * 1000 : n;
}

/**
 * The page making room for the sidebar, without re-laying it out on every frame.
 *
 * Pinning or unpinning changes the slot's width at once, so the page beside it
 * reflows ONCE, at its new width. It is then put back where it was (a transform)
 * and slides into place on the sidebar's own beat and curve (`--px-rail-ms`,
 * `--px-rail-ease`) while `.px-sidebar` glides its width over the same time: its
 * edge and the page's move together, as when the slot's width itself was eased.
 * A transform is drawn by the compositor, so the slide costs no layout; easing the
 * width re-wrapped every row and grid on the page on every frame of it.
 *
 * Only the pin moves it. A rail the window forces (or lets go of) is a resize,
 * which re-lays the page out anyway, so it just changes.
 */
function useRailSlide(slotRef: RefObject<HTMLDivElement | null>, shellRef: RefObject<HTMLDivElement | null>, railSlot: boolean, forced: boolean): void {
  const lastWidth = useRef<number | null>(null);
  const lastForced = useRef(forced);
  useLayoutEffect(() => {
    const slot = slotRef.current;
    const shell = shellRef.current;
    if (!slot || !shell) return;
    // the slot's new width; the page is laid out at its new size once, here
    const width = slot.offsetWidth;
    const before = lastWidth.current;
    const byPin = lastForced.current === forced;
    lastWidth.current = width;
    lastForced.current = forced;
    if (before === null || before === width || !byPin) return;
    if (typeof shell.animate !== 'function') return; // jsdom
    if (typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    // Toggled again mid-slide: start from where the page is drawn now (its old
    // place plus how far the last slide still had to go), so it turns around
    // instead of jumping.
    let from = before - width;
    const running = shell.getAnimations().find((a) => a.id === RAIL_SLIDE_ID);
    if (running) {
      from += new DOMMatrixReadOnly(getComputedStyle(shell).transform).m41;
      running.cancel();
    }
    const style = getComputedStyle(shell);
    const duration = cssTimeMs(style.getPropertyValue('--px-rail-ms'), 160);
    const easing = style.getPropertyValue('--px-rail-ease').trim() || 'cubic-bezier(0.4, 0, 0.2, 1)';
    const slide = shell.animate([{ transform: `translateX(${from}px)` }, { transform: 'translateX(0)' }], { duration, easing });
    slide.id = RAIL_SLIDE_ID;
  }, [slotRef, shellRef, railSlot, forced]);
}

export function Layout({ brand = 'Prisms', brandHref, groups, foot, active, onNavigate, onIntent, breadcrumb, sync, timer, clock, user, footer, bleed = false, frame = false, children }: LayoutProps) {
  const initial = (user?.name?.trim()?.[0] ?? user?.email?.[0] ?? '?').toUpperCase();
  const { rail, railSlot, forced, pinned, peeking, pointerPeek, hoverable, togglePin, pressTab, setHovering, setFocused, asideRef } = useSidebar();
  // the top bar's slot for the page's title row (state, not a ref, so pages re-render into it once it exists)
  const [headSlot, setHeadSlot] = useState<HTMLElement | null>(null);
  const [actionsSlot, setActionsSlot] = useState<HTMLElement | null>(null);
  const barRef = useRef<HTMLElement>(null);
  const midRef = useRef<HTMLDivElement>(null);
  const rightRef = useRef<HTMLDivElement>(null);
  useTabPlacement(barRef, midRef, rightRef, headSlot);
  const slotRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  useRailSlide(slotRef, shellRef, railSlot, forced);
  /**
   * Can the mark still OPEN something? Only while the sidebar is shut by choice.
   * A rail the window forced cannot be opened at all, so offering to would be a
   * button that visibly does nothing — there it falls through to navigating,
   * which at least works. A peek counts as open: it looks open, so the mark does
   * what an open sidebar's mark does.
   */
  const marksExpands = rail && !forced;
  const navRef = useScrollFade([groups, rail]);
  /** The nav item the brand points at, for the mark's accessible name. */
  const home = brandHref === undefined
    ? undefined
    : [...groups.flatMap((g) => g.items), ...(foot ?? [])].find((i) => i.href === brandHref);
  return (
    <div className={`px-app${rail ? ' px-app--rail' : ''}${frame ? ' px-app--frame' : ''}`}>
      <IconSprite />
      {/* The slot is what the page sees: a rail's width whenever the sidebar is
          shut, so opening it from there (a peek) floats it over the page instead
          of shoving the page aside. Pinned, the slot is the whole sidebar. */}
      <div ref={slotRef} className={`px-sidebar-slot${railSlot ? ' px-sidebar-slot--rail' : ''}`}>
      <aside
        ref={asideRef}
        // `--hover` and `--ptr` let CSS open and shut the rail's LOOK on `:hover`, in the
        // same frame the wait ends or the pointer leaves; the state below catches up after.
        className={`px-sidebar${rail ? ' px-sidebar--rail' : ''}${peeking ? ' px-sidebar--peek' : ''}${hoverable ? ' px-sidebar--hover' : ''}${pointerPeek ? ' px-sidebar--ptr' : ''}`}
        data-state={rail ? 'rail' : peeking ? 'peek' : 'open'}
        data-pinned={pinned ? 'true' : 'false'}
        // the peek's whole input: resting on it opens it, leaving closes it again
        onMouseEnter={(e) => setHovering(true, { x: e.clientX, y: e.clientY })}
        // gone from the window altogether (nothing it went to): a leave wherever it says it is
        onMouseLeave={(e) => setHovering(false, e.nativeEvent.relatedTarget === null ? undefined : { x: e.clientX, y: e.clientY })}
        // …and pressing a tab on the shut rail goes there without opening it
        onMouseDownCapture={(e) => {
          if ((e.target as Element).closest?.('.px-navlink')) pressTab();
        }}
        // The brand mark is the one thing here that does NOT peek. It is the
        // rail's explicit way open, and a focus peek would open the sidebar the
        // instant it was tabbed to — which swaps the mark from a button to a
        // link, i.e. unmounts the element holding focus. Focus would fall to the
        // body, the blur below would read that as leaving, and the rail would
        // shut again under a keyboard that had just arrived. Skipping it costs
        // one tab stop: the next stop is a nav link, which peeks as it always
        // did, and pressing the mark opens the sidebar outright.
        onFocus={(e) => {
          if (!(e.target as Element).closest?.('[data-brand-mark]')) setFocused(true);
        }}
        // focus-WITHIN: ignore the blur half of a move between two children,
        // which would otherwise shut the rail between every pair of nav links
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
        }}
      >
        <div className="px-brand">
          {/* The mark carries whichever job the sidebar leaves it. Shut, it is
              the way back open — the rail's chevron was removed on the grounds
              that you are already pointing at the sidebar, and the mark is the
              biggest thing on it. Open, there is nothing left to expand, so it
              becomes what a logo usually is: the way home. Same 22px badge in
              both, so nothing moves as the job changes. */}
          {marksExpands ? (
            <button
              type="button"
              className="px-brand-logo px-brand-logo--act"
              data-testid="brand-expand"
              data-brand-mark=""
              aria-label="expand sidebar"
              aria-expanded={false}
              title="Expand sidebar"
              // expanding by hand is pinning: the rail only ever shows unpinned
              onClick={togglePin}
            >
              <ThresholdMark size={22} variant="single" />
            </button>
          ) : home !== undefined ? (
            <a
              href={home.href}
              className="px-brand-logo px-brand-logo--act"
              data-testid="brand-home"
              data-brand-mark=""
              aria-label={`${brand} — go to ${home.label}`}
              title={`Go to ${home.label}`}
              draggable={false} // the mark is a link too, and picks up the same way
              onClick={(e) => {
                if (onNavigate) {
                  e.preventDefault();
                  onNavigate(home.href);
                }
              }}
            >
              <ThresholdMark size={22} variant="single" />
            </a>
          ) : (
            <span className="px-brand-logo"><ThresholdMark size={22} variant="single" /></span>
          )}
          <span className="px-brand-lbl">{brand}</span>
          {/* The pin is the sidebar's only control, and it belongs to a sidebar
              that is SHOWING: pressed, it holds it expanded; released, it lets
              it fold to the rail. A rail carries none — it is opened by resting
              on it or by pressing the mark. */}
          {!rail && (
            <div className="px-sidebar-ctl">
              <button
                className={`px-btn px-btn--icon px-pin-toggle${pinned ? ' px-pin-toggle--on' : ''}`}
                data-testid="sidebar-pin"
                aria-label={pinned ? 'unpin sidebar' : 'pin sidebar open'}
                aria-pressed={pinned}
                title={pinned ? 'Unpin — collapse the sidebar' : 'Pin — keep the sidebar expanded'}
                onClick={togglePin}
              >
                <Ic name="pin" />
              </button>
            </div>
          )}
        </div>
        <nav className="px-nav" ref={navRef}>
          {/* Scrolls sideways, as the canvas mockup's nav does: on the rail the links' hidden
              words and counts still take their width, so the browser draws its own sideways
              scroll bar along the bottom, just over the divider (◂ ● ▸). As the column opens
              its thumb grows, and the bar is gone once everything fits. The outer nav keeps
              the up-and-down scroll, which draws no bar. */}
          <div className="px-nav-in" data-testid="nav-in">
            {groups.map((group, gi) => (
              <div key={group.label ?? `g${gi}`}>
                {group.label && <div className="px-nav-group">{group.label}</div>}
                {group.items.map((item) => (
                  <NavLink key={item.key} item={item} active={item.href === active} onNavigate={onNavigate} onIntent={onIntent} rail={rail} />
                ))}
              </div>
            ))}
          </div>
        </nav>
        <div className="px-sidebar-foot">
          {foot?.map((item) => (
            <NavLink key={item.key} item={item} active={item.href === active} onNavigate={onNavigate} onIntent={onIntent} rail={rail} />
          ))}
          {user && (
            <div className="px-sidebar-user" title={user.email}>
              <span className="px-avatar">{initial}</span>
              <span className="px-sidebar-email">{user.email}</span>
            </div>
          )}
          <div className="px-sidebar-actions">{footer}</div>
        </div>
      </aside>
      </div>
      <div ref={shellRef} className="px-shell">
        <header className="px-topbar" ref={barRef}>
          {/* the collapse control used to live here; it belongs to the thing it
              collapses, so it now sits in the sidebar's own brand row. */}
          {/* The page's own title row is portalled in here (PageHead); the
              page name is only the fallback while a screen loads (or for one
              that has none): just the name, set like the title that replaces
              it, so the swap is seamless. */}
          <div className="px-topbar-head" ref={setHeadSlot} />
          <div className="px-crumb">{breadcrumb.page}</div>
          {/* the running timer: a tab hanging from the bar's top edge, placed by `useTabPlacement` */}
          <div className="px-topbar-mid" ref={midRef}>
            {timer}
          </div>
          <div className="px-topbar-right" ref={rightRef}>
            {/* a page's own controls (PageActions) lead the right-hand group */}
            <div className="px-topbar-actions" ref={setActionsSlot} />
            {clock ?? <NowClock />}
            {sync}
            {/* no avatar here: the account lives in the sidebar's foot, once */}
          </div>
        </header>
        <main className={`px-content${bleed ? ' px-content--bleed' : ''}`}>
          <PageHeadSlot.Provider value={headSlot}>
            <PageActionsSlot.Provider value={actionsSlot}>{children}</PageActionsSlot.Provider>
          </PageHeadSlot.Provider>
        </main>
      </div>
    </div>
  );
}
