// @vitest-environment jsdom
/**
 * The app shell's sidebar: its one control, and the two inputs that argue over
 * whether it is open — the pin (pinned = expanded, unpinned = the rail; there
 * is no separate collapse button) and the window width that overrules it.
 *
 * The load-bearing property is the PEEK: the pointer resting on the rail opens
 * it and leaving shuts it again, WITHOUT that ever being mistaken
 * for the user's preference. Unpin it, peek at it, walk away, and it is still
 * a rail. Pressing one of the rail's tabs is not resting: it stays shut.
 *
 * Driven through the real `Layout` from `@prisms/ui` (the web app is its only
 * consumer) with vitest's fake timers standing in for the peek's patience. The
 * length of that wait is pinned by its own case below rather than named here,
 * where it had already gone stale.
 */
import { createElement } from 'react';

import { EDGE_DELAY_MS, Layout, PEEK_DELAY_MS, RAIL_EDGE_X } from '@prisms/ui';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installMemoryStorage } from './util/memory-storage';

const RAIL_KEY = 'prisms.sidebar.collapsed';
const PIN_KEY = 'prisms.sidebar.pinned';

// two items, so focus can be moved BETWEEN links inside the sidebar. My Day is
// appended (not prepended) so the two links the focus tests reach for stay first.
const GROUPS = [
  {
    label: 'My work',
    items: [
      { key: 'agenda', label: 'Agenda', href: '/agenda', icon: 'cal' as const },
      { key: 'tasks', label: 'Tasks', href: '/tasks', icon: 'list' as const },
      { key: 'myday', label: 'My Day', href: '/', icon: 'sun' as const },
    ],
  },
];
/** Where the brand mark points once the sidebar is open. */
const HOME = '/';

let storage: Storage;

beforeEach(() => {
  storage = installMemoryStorage();
  vi.useFakeTimers();
  window.innerWidth = 1400; // wide enough that nothing is forced
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  storage.clear();
});

function mount(extra: Partial<Parameters<typeof Layout>[0]> = {}) {
  return render(
    createElement(Layout, {
      groups: GROUPS,
      active: '/agenda',
      breadcrumb: { section: 'My work', page: 'Agenda' },
      children: null,
      ...extra,
    }),
  );
}

const aside = () => document.querySelector('.px-sidebar') as HTMLElement;
const state = () => aside().dataset.state;
const pin = () => screen.queryByTestId('sidebar-pin');
const navlink = () => document.querySelector('.px-navlink') as HTMLElement;
/** The brand mark in each of its two jobs. */
const markExpand = () => screen.queryByTestId('brand-expand');
const markHome = () => screen.queryByTestId('brand-home');

/**
 * Unpin, and walk the pointer away as a person does: right after the press the rail
 * ignores entries until the pointer has really left (the pin unmounting under a still
 * pointer re-reports one).
 */
function unpinAndLeave() {
  fireEvent.click(pin()!);
  fireEvent.mouseLeave(aside());
}

/** Rest the pointer on the sidebar for `ms`, in one uninterrupted stay. */
function hoverFor(ms: number) {
  fireEvent.mouseEnter(aside());
  act(() => void vi.advanceTimersByTime(ms));
}

describe('where the control lives', () => {
  it('puts the pin inside the sidebar, not the topbar', () => {
    mount();
    expect(aside().contains(pin()!)).toBe(true);
    expect(document.querySelector('.px-topbar')!.contains(pin())).toBe(false);
  });

  it('has no collapse chevron — the pin is the only control', () => {
    mount();
    expect(screen.queryByTestId('sidebar-toggle')).toBeNull();
    expect(aside().querySelectorAll('.px-sidebar-ctl button')).toHaveLength(1);
  });

  it('starts expanded and pinned for someone who has never touched it', () => {
    mount();
    expect(state()).toBe('open');
    expect(pin()!.getAttribute('aria-pressed')).toBe('true');
  });

  it('keeps an old collapse preference as an unpinned rail', () => {
    // the retired chevron's key, read once for anyone with no pin stored yet
    storage.setItem(RAIL_KEY, '1');
    mount();
    expect(state()).toBe('rail');
  });

  it('lets nothing in it be picked up', () => {
    // Every item here is an anchor, and an anchor drags by default: press and
    // move and the browser peels a URL off it, which reads as a sidebar you can
    // reorder — right up until dropping it does nothing.
    mount({ brandHref: HOME });
    const anchors = [...aside().querySelectorAll('a')];
    expect(anchors.length).toBeGreaterThan(1); // the nav items, and the brand mark
    for (const a of anchors) expect(a.getAttribute('draggable')).toBe('false');
  });

  it('collapses when unpinned', () => {
    mount();
    expect(pin()!.getAttribute('aria-label')).toBe('unpin sidebar');
    fireEvent.click(pin()!);
    expect(state()).toBe('rail');
  });

  it('remembers the collapse across a remount', () => {
    mount();
    fireEvent.click(pin()!);
    expect(storage.getItem(PIN_KEY)).toBe('0');
    cleanup();
    mount();
    expect(state()).toBe('rail');
  });

  it('takes the pin away on the rail', () => {
    // the rail is opened by resting on it or by pressing the mark, and the pin
    // has nothing to hold open while it is shut. The brand mark stays, wearing
    // its other job.
    mount();
    fireEvent.click(pin()!);
    expect(pin()).toBeNull();
    expect(aside().querySelector('.px-sidebar-ctl')).toBeNull();
  });
});

describe('the rail’s ◂ ● ▸ over the foot', () => {
  // The browser's own sideways scroll bar, as in the canvas mockup: the links sit in a box
  // that scrolls sideways, as tall as the nav, so its bar runs just over the divider. The
  // bar itself is drawn (or not) by the browser; the e2e scroll-bar spec measures it.
  it('keeps the links in the sideways-scrolling box, right above the foot', () => {
    mount();
    const inner = screen.getByTestId('nav-in');
    expect(inner.parentElement?.classList.contains('px-nav')).toBe(true);
    expect(inner.parentElement?.nextElementSibling?.classList.contains('px-sidebar-foot')).toBe(true);
    expect(inner.contains(screen.getByTestId('nav-tasks'))).toBe(true);
  });
});
describe('a counted item, once the count has folded away', () => {
  const withBadge = (badge: number) => [{ items: [{ key: 'tasks', label: 'Tasks', href: '/tasks', icon: 'list' as const, badge }] }];
  const dot = () => screen.getByTestId('nav-tasks').querySelector('.px-nav-dot');

  // neutral-toned on purpose: the dot is not reserved for alerts
  it('keeps a dot while something is pending', () => {
    mount({ groups: withBadge(3) });
    expect(dot()).not.toBeNull();
  });

  it('has none when nothing is', () => {
    mount({ groups: withBadge(0) });
    expect(dot()).toBeNull();
  });
});

describe('resting the pointer on the rail', () => {
  const collapse = unpinAndLeave;

  it('opens it once the pointer has rested there, and not before', () => {
    mount();
    collapse();
    hoverFor(PEEK_DELAY_MS - 1);
    expect(state()).toBe('rail');
    act(() => void vi.advanceTimersByTime(1));
    expect(state()).toBe('peek');
  });

  it('waits 750 ms: long enough to reach an icon and press it', () => {
    expect(PEEK_DELAY_MS).toBe(750);
  });

  it('opens a rail that has no chevron of its own', () => {
    mount();
    collapse();
    expect(pin()).toBeNull(); // the brand mark is the only press left
    hoverFor(PEEK_DELAY_MS);
    expect(state()).toBe('peek');
    expect(pin()).not.toBeNull(); // …and now there is something else to press
  });

  it('shuts again when the pointer leaves', () => {
    mount();
    collapse();
    hoverFor(PEEK_DELAY_MS);
    expect(state()).toBe('peek');
    fireEvent.mouseLeave(aside());
    expect(state()).toBe('rail');
  });

  it('never opens for a pointer gone before it could', () => {
    mount();
    collapse();
    fireEvent.mouseEnter(aside());
    fireEvent.mouseLeave(aside());
    act(() => void vi.advanceTimersByTime(PEEK_DELAY_MS * 2)); // the old timer must not fire
    expect(state()).toBe('rail');
  });

  it('is not a preference — a peek never becomes the resting state', () => {
    mount();
    collapse();
    hoverFor(PEEK_DELAY_MS);
    fireEvent.mouseLeave(aside());
    expect(storage.getItem(PIN_KEY)).toBe('0');
    cleanup();
    mount();
    expect(state()).toBe('rail');
  });

  it('leaves an already-open sidebar alone', () => {
    mount();
    hoverFor(PEEK_DELAY_MS);
    expect(state()).toBe('open'); // not 'peek' — it was never shut
  });

  it('stays shut after an unpin, though the pointer never left the button', () => {
    // the pin is ON the sidebar, so the pointer is always resting
    // there when it is pressed. Re-arming from that would re-open what was just
    // shut a beat later, and read as a broken button.
    mount();
    fireEvent.mouseEnter(aside());
    fireEvent.click(pin()!);
    act(() => void vi.advanceTimersByTime(PEEK_DELAY_MS * 3));
    expect(state()).toBe('rail');
  });

  it('…and opens again once the pointer has actually been away and back', () => {
    mount();
    fireEvent.mouseEnter(aside());
    fireEvent.click(pin()!);
    fireEvent.mouseLeave(aside());
    hoverFor(PEEK_DELAY_MS);
    expect(state()).toBe('peek');
  });

  it('ignores an entry the pointer never made', () => {
    // the pin unmounting under a still pointer reports a fresh entry: right after
    // unpinning, no entry counts until the pointer has really left
    mount();
    fireEvent.click(pin()!);
    hoverFor(PEEK_DELAY_MS * 3);
    expect(state()).toBe('rail');
    // …while one it did make still opens it
    fireEvent.mouseLeave(aside());
    fireEvent.mouseEnter(aside(), { clientX: 20, clientY: 300 });
    act(() => void vi.advanceTimersByTime(PEEK_DELAY_MS));
    expect(state()).toBe('peek');
  });

  it('reads where the pointer is from the entry itself, which comes before its move', () => {
    // the browser fires mouseenter BEFORE the mousemove that brought the pointer, so the
    // last move seen is where it came from (off the rail): the entry's own spot decides
    mount();
    unpinAndLeave();
    const box = { left: 0, top: 0, right: 52, bottom: 800, width: 52, height: 800, x: 0, y: 0 };
    aside().getBoundingClientRect = () => ({ ...box, toJSON: () => box }) as DOMRect;
    fireEvent.mouseMove(window, { clientX: 900, clientY: 400 }); // last seen: off it
    fireEvent.mouseEnter(aside(), { clientX: 20, clientY: 300 }); // arriving on it
    act(() => void vi.advanceTimersByTime(PEEK_DELAY_MS));
    expect(state()).toBe('peek');
  });

  it('shuts a peek when the pointer really moves off it, leave event or not', () => {
    // a peek that opened on that phantom entry gets no leave either: a real
    // move anywhere off the sidebar is what counts
    mount();
    unpinAndLeave();
    const box = { left: 0, top: 0, right: 211, bottom: 800, width: 211, height: 800, x: 0, y: 0 };
    aside().getBoundingClientRect = () => ({ ...box, toJSON: () => box }) as DOMRect;
    fireEvent.mouseMove(window, { clientX: 100, clientY: 300 });
    fireEvent.mouseEnter(aside(), { clientX: 100, clientY: 300 });
    expect(state()).toBe('peek');
    fireEvent.mouseMove(window, { clientX: 150, clientY: 500 }); // still on it
    expect(state()).toBe('peek');
    fireEvent.mouseMove(window, { clientX: 900, clientY: 400 }); // no mouseLeave fired
    expect(state()).toBe('rail');
  });
});

describe('where the pointer rests on the rail: a tab, the icons, or the edge up to the right border', () => {
  const EDGE = RAIL_EDGE_X + 6;
  const ICON = 26;
  const waiting = () => aside().hasAttribute('data-wait'); // what holds the CSS `:hover` look shut

  /** A shut rail with a real box, and the pointer out on the page. */
  function rail(width = 52) {
    mount();
    unpinAndLeave();
    const box = { left: 0, top: 0, right: width, bottom: 800, width, height: 800, x: 0, y: 0 };
    aside().getBoundingClientRect = () => ({ ...box, toJSON: () => box }) as DOMRect;
    fireEvent.mouseMove(window, { clientX: 900, clientY: 300 });
  }
  const enterAt = (x: number) => {
    fireEvent.mouseEnter(aside(), { clientX: x, clientY: 300 });
    fireEvent.mouseMove(window, { clientX: x, clientY: 300 });
  };
  const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

  it('waits 1.3 s', () => {
    expect(EDGE_DELAY_MS).toBe(1300);
  });

  it('does not open for a pointer that only reaches the edge', () => {
    rail();
    enterAt(EDGE);
    expect(waiting()).toBe(true);
    wait(EDGE_DELAY_MS - 1);
    expect(state()).toBe('rail');
  });

  it('opens once the pointer has stayed there long enough, moving about or not', () => {
    rail();
    enterAt(EDGE);
    wait(EDGE_DELAY_MS - 100);
    fireEvent.mouseMove(window, { clientX: EDGE + 2, clientY: 340 }); // still on it: the same stay
    wait(100);
    expect(state()).toBe('peek');
    expect(waiting()).toBe(false);
  });

  /** Move onto a tab's highlighted row: still on the edge, unless told otherwise. */
  const onTab = (key: string, x = EDGE) => fireEvent.mouseMove(screen.getByTestId(`nav-${key}`), { clientX: x, clientY: 300 });

  it('waits only 750 ms on a highlighted tab', () => {
    rail();
    enterAt(EDGE);
    onTab('tasks');
    wait(PEEK_DELAY_MS - 1);
    expect(state()).toBe('rail');
    wait(1);
    expect(state()).toBe('peek');
  });

  it('goes back to the long wait off the tab, counted from the arrival', () => {
    rail();
    enterAt(EDGE);
    onTab('tasks');
    wait(500);
    fireEvent.mouseMove(aside(), { clientX: EDGE, clientY: 340 });
    wait(EDGE_DELAY_MS - 501);
    expect(state()).toBe('rail');
    wait(1);
    expect(state()).toBe('peek');
  });

  it('never waits longer than the long wait, however many tabs it crosses', () => {
    rail();
    enterAt(EDGE);
    onTab('tasks');
    wait(600);
    onTab('agenda');
    wait(600);
    expect(state()).toBe('rail'); // neither tab held the pointer for 750 ms
    onTab('tasks');
    wait(EDGE_DELAY_MS - 1200);
    expect(state()).toBe('peek');
  });

  it('waits on the icons too, the same as on the rest of their tab', () => {
    rail();
    enterAt(ICON);
    expect(waiting()).toBe(true);
    onTab('tasks', ICON);
    wait(500);
    onTab('tasks', EDGE); // along the same tab: the same stay
    wait(PEEK_DELAY_MS - 501);
    expect(state()).toBe('rail');
    wait(1);
    expect(state()).toBe('peek');
    expect(waiting()).toBe(false);
  });

  it('does not open for a pointer passing over one icon after another', () => {
    rail();
    enterAt(ICON);
    onTab('agenda', ICON);
    wait(PEEK_DELAY_MS - 200);
    onTab('tasks', ICON);
    wait(PEEK_DELAY_MS - 200);
    expect(state()).toBe('rail');
  });

  it('stays open as the pointer moves back over where the edge was', () => {
    rail();
    enterAt(ICON);
    wait(PEEK_DELAY_MS);
    expect(state()).toBe('peek');
    fireEvent.mouseMove(window, { clientX: EDGE, clientY: 300 });
    expect(state()).toBe('peek');
    expect(waiting()).toBe(false);
  });

  it('starts the wait over for a pointer that left', () => {
    rail();
    enterAt(EDGE);
    wait(EDGE_DELAY_MS - 100);
    fireEvent.mouseLeave(aside());
    expect(waiting()).toBe(false);
    wait(EDGE_DELAY_MS);
    expect(state()).toBe('rail');
    enterAt(EDGE);
    wait(EDGE_DELAY_MS - 1);
    expect(state()).toBe('rail');
  });

  it('opens at once for a pointer back on a sidebar still folding shut', () => {
    rail(150);
    enterAt(120);
    expect(state()).toBe('peek');
  });
});

describe('pressing a tab on the shut rail', () => {
  const ICON = 26;
  const wait = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  const tab = (key: string) => screen.getByTestId(`nav-${key}`);
  const press = (key: string) => {
    fireEvent.mouseDown(tab(key), { clientX: ICON, clientY: 300 });
    fireEvent.mouseUp(tab(key), { clientX: ICON, clientY: 300 });
    fireEvent.click(tab(key), { clientX: ICON, clientY: 300 });
  };
  let onNavigate: ReturnType<typeof vi.fn<(href: string) => void>>;
  let width = 52;

  /** A shut rail with a real box, and the pointer on one of its icons. */
  function onIcon(key: string) {
    onNavigate = vi.fn<(href: string) => void>();
    mount({ onNavigate });
    unpinAndLeave();
    width = 52;
    aside().getBoundingClientRect = () => {
      const box = { left: 0, top: 0, right: width, bottom: 800, width, height: 800, x: 0, y: 0 };
      return { ...box, toJSON: () => box } as DOMRect;
    };
    fireEvent.mouseMove(window, { clientX: 900, clientY: 300 });
    fireEvent.mouseEnter(aside(), { clientX: ICON, clientY: 300 });
    fireEvent.mouseMove(tab(key), { clientX: ICON, clientY: 300 });
  }

  it('goes there and stays shut, however long the pointer then rests on it', () => {
    onIcon('tasks');
    wait(200);
    press('tasks');
    expect(onNavigate).toHaveBeenCalledWith('/tasks');
    wait(10_000);
    expect(state()).toBe('rail');
    expect(aside().className).not.toContain('px-sidebar--hover'); // nor may CSS open its look
  });

  it('stays shut through one tab after another', () => {
    onIcon('tasks');
    press('tasks');
    fireEvent.mouseMove(tab('agenda'), { clientX: ICON, clientY: 260 });
    wait(2000);
    press('agenda');
    wait(2000);
    expect(onNavigate.mock.calls).toEqual([['/tasks'], ['/agenda']]);
    expect(state()).toBe('rail');
  });

  // The page switch is a View Transition, which captures the sidebar: the browser reports
  // the pointer gone as it starts and back as it ends, though it never moved.
  const pageSwitch = () => {
    fireEvent.mouseLeave(aside(), { clientX: ICON, clientY: 300, relatedTarget: document.documentElement });
    wait(400);
    fireEvent.mouseEnter(aside(), { clientX: ICON, clientY: 300, relatedTarget: document.documentElement });
  };

  it('is not opened by the page switch it starts', () => {
    onIcon('tasks');
    press('tasks');
    pageSwitch();
    wait(10_000);
    expect(state()).toBe('rail');
  });

  it('opens again for a pointer that has left and come back to rest', () => {
    onIcon('tasks');
    press('tasks');
    fireEvent.mouseLeave(aside(), { clientX: 300, clientY: 300, relatedTarget: document.body });
    fireEvent.mouseEnter(aside(), { clientX: ICON, clientY: 300, relatedTarget: document.body });
    wait(PEEK_DELAY_MS);
    expect(state()).toBe('peek');
  });

  it('leaves a sidebar the pointer had already opened open, page switch and all', () => {
    onIcon('tasks');
    wait(PEEK_DELAY_MS);
    expect(state()).toBe('peek');
    width = 211;
    press('tasks');
    pageSwitch();
    expect(state()).toBe('peek');
    fireEvent.mouseLeave(aside(), { clientX: 300, clientY: 300, relatedTarget: document.body });
    expect(state()).toBe('rail');
  });
});

describe('the pin holds on every screen', () => {
  it('keeps a pinned sidebar open on the canvas too, where the page runs edge to edge', () => {
    mount({ bleed: true });
    expect(state()).toBe('open');
    expect(pin()!.getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('.px-sidebar-slot--rail')).toBeNull();
  });

  it('takes no screen-level fold any more: Layout has no such prop', () => {
    mount({ bleed: true, ...({ fold: true } as object) });
    expect(state()).toBe('open');
    expect(document.querySelector('.px-app--fold')).toBeNull();
  });
});

describe('opening on the pointer, in CSS, as the canvas mockup does', () => {
  const collapse = unpinAndLeave;

  it('marks a shut rail as one the pointer may open, so `:hover` opens its look once it has rested', () => {
    mount();
    expect(aside().className).not.toContain('px-sidebar--hover'); // pinned open: nothing to open
    collapse(); // unpin, and the pointer walks away: re-armed
    expect(aside().className).toContain('px-sidebar--rail');
    expect(aside().className).toContain('px-sidebar--hover');
  });

  it('does not spring open under the pointer that just unpinned it, until it leaves', () => {
    mount();
    fireEvent.click(pin()!); // the pointer is still resting where the pin was
    expect(aside().className).not.toContain('px-sidebar--hover');
    fireEvent.mouseLeave(aside());
    expect(aside().className).toContain('px-sidebar--hover');
  });

  it('marks a pointer peek, so it looks shut the moment the pointer is off it', () => {
    mount();
    collapse();
    hoverFor(PEEK_DELAY_MS);
    expect(state()).toBe('peek');
    expect(aside().className).toContain('px-sidebar--ptr');
  });

  it('never offers the window-forced rail to the pointer', () => {
    window.innerWidth = 600; // the setup puts it back before every case
    mount();
    expect(state()).toBe('rail');
    expect(aside().className).not.toContain('px-sidebar--hover');
  });
});

describe('the page beside it', () => {  it('lets the page run edge to edge when asked', () => {
    mount({ bleed: true });
    expect(document.querySelector('.px-content--bleed')).not.toBeNull();
    cleanup();
    mount();
    expect(document.querySelector('.px-content--bleed')).toBeNull();
  });
});

/**
 * The slot changes width at once (no per-frame re-layout of the page); the page
 * then slides from where it was on a transform, alongside the sidebar's glide.
 * jsdom has no layout and no Web Animations, so the slot's widths and
 * `Element.animate` stand in for the browser's.
 */
describe('the page making room as the pin moves', () => {
  type Slide = { keyframes: Keyframe[]; options: KeyframeAnimationOptions; target: Element };
  let slides: Slide[];
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  const realMatchMedia = window.matchMedia;

  beforeEach(() => {
    slides = [];
    proto.animate = function animate(this: Element, keyframes: Keyframe[], options: KeyframeAnimationOptions) {
      slides.push({ keyframes, options, target: this });
      return { id: '', cancel: () => undefined };
    };
    proto.getAnimations = () => [];
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get(this: HTMLElement) {
        if (!this.classList.contains('px-sidebar-slot')) return 0;
        return this.classList.contains('px-sidebar-slot--rail') ? 52 : 211;
      },
    });
  });

  afterEach(() => {
    delete proto.animate;
    delete proto.getAnimations;
    delete (HTMLElement.prototype as unknown as { offsetWidth?: number }).offsetWidth;
    window.matchMedia = realMatchMedia;
  });

  const shellSlides = () => slides.filter((s) => (s.target as HTMLElement).classList.contains('px-shell'));

  it('does not move on first paint', () => {
    mount();
    expect(shellSlides()).toHaveLength(0);
  });

  it('slides the page left from where it stood when unpinned, on the sidebar’s beat', () => {
    mount();
    unpinAndLeave();
    const [slide] = shellSlides();
    expect(slide).toBeDefined();
    expect(slide!.keyframes).toEqual([{ transform: 'translateX(159px)' }, { transform: 'translateX(0)' }]);
    expect(slide!.options.duration).toBe(160);
  });

  it('slides it right, out from under the sidebar, when pinned open again', () => {
    storage.setItem(PIN_KEY, '0');
    mount();
    fireEvent.click(markExpand()!);
    const [slide] = shellSlides();
    expect(slide!.keyframes).toEqual([{ transform: 'translateX(-159px)' }, { transform: 'translateX(0)' }]);
  });

  it('just changes when the window forces the rail — a resize re-lays the page out anyway', () => {
    mount();
    act(() => {
      window.innerWidth = 800;
      window.dispatchEvent(new Event('resize'));
    });
    expect(state()).toBe('rail');
    expect(shellSlides()).toHaveLength(0);
  });

  it('stays still where reduced motion is asked for', () => {
    window.matchMedia = ((q: string) => ({ matches: q.includes('reduce'), media: q })) as unknown as typeof window.matchMedia;
    mount();
    unpinAndLeave();
    expect(shellSlides()).toHaveLength(0);
  });
});

describe('the pin', () => {
  it('holds the sidebar open across a remount', () => {
    storage.setItem(PIN_KEY, '0');
    mount();
    hoverFor(PEEK_DELAY_MS);
    fireEvent.click(pin()!);
    expect(pin()!.getAttribute('aria-pressed')).toBe('true');
    expect(storage.getItem(PIN_KEY)).toBe('1');
    cleanup();
    mount();
    expect(state()).toBe('open');
  });

  it('says what pressing it will do', () => {
    mount();
    expect(pin()!.getAttribute('title')).toContain('collapse');
    unpinAndLeave();
    hoverFor(PEEK_DELAY_MS);
    expect(pin()!.getAttribute('aria-pressed')).toBe('false');
    expect(pin()!.getAttribute('title')).toContain('keep the sidebar expanded');
  });

  it('outranks an old collapse preference once it is stored', () => {
    storage.setItem(RAIL_KEY, '1');
    storage.setItem(PIN_KEY, '1');
    mount();
    expect(state()).toBe('open');
  });

  it('can be set from a peek, holding open what the pointer opened', () => {
    mount();
    unpinAndLeave();
    hoverFor(PEEK_DELAY_MS);
    expect(state()).toBe('peek');
    fireEvent.click(pin()!);
    fireEvent.mouseLeave(aside()); // walking away no longer shuts it
    expect(state()).toBe('open');
    expect(aside().dataset.pinned).toBe('true');
  });

  it('does not re-open a sidebar unpinned from a peek under the cursor', () => {
    // unpinning IS the collapse now, so re-arming beneath the pointer that just
    // pressed it would undo the press a beat later
    mount();
    unpinAndLeave();
    fireEvent.mouseEnter(aside());
    act(() => void vi.advanceTimersByTime(PEEK_DELAY_MS));
    fireEvent.click(pin()!); // pin from the peek
    fireEvent.click(pin()!); // unpin, pointer still resting on it
    expect(state()).toBe('rail');
    act(() => void vi.advanceTimersByTime(PEEK_DELAY_MS * 3));
    expect(state()).toBe('rail');
  });
});

describe('the brand mark', () => {
  // One mark, two jobs, decided by what the sidebar is already doing: shut, it
  // opens; open, there is nothing left to expand so it goes home.
  const collapse = unpinAndLeave;

  it('opens the sidebar when it is shut', () => {
    mount({ brandHref: HOME });
    collapse();
    expect(state()).toBe('rail');
    expect(markHome()).toBeNull(); // not offering to navigate while it is shut
    fireEvent.click(markExpand()!);
    expect(state()).toBe('open');
  });

  it('opening it that way is a PREFERENCE, not a peek', () => {
    // pressing the mark is a deliberate act, so it must outlive the pointer
    // walking away — unlike a hover peek, which is not a choice at all.
    mount({ brandHref: HOME });
    collapse();
    fireEvent.click(markExpand()!);
    fireEvent.mouseLeave(aside());
    expect(state()).toBe('open');
    expect(storage.getItem(PIN_KEY)).toBe('1'); // expanding by hand is pinning
    cleanup();
    mount({ brandHref: HOME });
    expect(state()).toBe('open');
  });

  it('goes to My Day when the sidebar is already open', () => {
    const onNavigate = vi.fn();
    mount({ brandHref: HOME, onNavigate });
    expect(markExpand()).toBeNull(); // nothing left to expand
    fireEvent.click(markHome()!);
    expect(onNavigate).toHaveBeenCalledWith(HOME);
  });

  it('takes its accessible name from the nav item it points at', () => {
    // derived rather than passed, so the mark cannot come to disagree with the
    // label the nav shows for the same route
    mount({ brandHref: HOME });
    expect(markHome()!.getAttribute('aria-label')).toBe('Prisms — go to My Day');
    expect(markHome()!.getAttribute('href')).toBe(HOME);
  });

  it('navigates rather than expands during a peek — it looks open, so it acts open', () => {
    const onNavigate = vi.fn();
    mount({ brandHref: HOME, onNavigate });
    collapse();
    hoverFor(PEEK_DELAY_MS);
    expect(state()).toBe('peek');
    expect(markExpand()).toBeNull();
    fireEvent.click(markHome()!);
    expect(onNavigate).toHaveBeenCalledWith(HOME);
  });

  it('stays inert on an open sidebar with nowhere to point', () => {
    mount(); // no brandHref
    expect(markHome()).toBeNull();
    expect(markExpand()).toBeNull();
    expect(document.querySelector('.px-brand-logo')!.tagName).toBe('SPAN');
  });

  it('still opens a shut sidebar with no brandHref — that job needs no route', () => {
    mount();
    fireEvent.click(pin()!);
    fireEvent.click(markExpand()!);
    expect(state()).toBe('open');
  });

  it('says which job it is doing', () => {
    mount({ brandHref: HOME });
    fireEvent.click(pin()!);
    expect(markExpand()!.getAttribute('aria-label')).toBe('expand sidebar');
    expect(markExpand()!.getAttribute('aria-expanded')).toBe('false');
  });

  it('survives being tabbed to — the focus peek must not pull it out from under the keyboard', () => {
    // The mark is the rail's EXPLICIT way open, so it does not also peek. If it
    // did, landing on it would open the sidebar, which swaps the button for a
    // link — unmounting the element that holds focus, dropping focus to the
    // body, and shutting the rail again under a keyboard that had just arrived.
    mount({ brandHref: HOME });
    collapse();
    act(() => {
      fireEvent.keyDown(window, { key: 'Tab' });
      markExpand()!.focus();
    });
    expect(state()).toBe('rail'); // did NOT peek
    expect(markExpand()).not.toBeNull(); // …so the button is still there
    expect(document.activeElement).toBe(markExpand()); // …still holding focus
  });

  it('and pressing it from there opens the sidebar outright', () => {
    mount({ brandHref: HOME });
    collapse();
    act(() => {
      fireEvent.keyDown(window, { key: 'Tab' });
      markExpand()!.focus();
    });
    fireEvent.click(markExpand()!);
    expect(state()).toBe('open');
  });

  it('costs exactly one tab stop — the next one peeks as it always did', () => {
    mount({ brandHref: HOME });
    collapse();
    act(() => {
      fireEvent.keyDown(window, { key: 'Tab' });
      markExpand()!.focus();
    });
    expect(state()).toBe('rail');
    act(() => {
      fireEvent.keyDown(window, { key: 'Tab' });
      navlink().focus();
    });
    expect(state()).toBe('peek');
  });

  it('holds a peek open when focus moves BACK onto the mark', () => {
    // the blur half of that move must not read as leaving the sidebar
    mount({ brandHref: HOME });
    collapse();
    act(() => {
      fireEvent.keyDown(window, { key: 'Tab' });
      navlink().focus();
    });
    expect(state()).toBe('peek');
    act(() => markHome()!.focus());
    expect(state()).toBe('peek');
  });
});

describe('a window too narrow for any of it', () => {
  beforeEach(() => {
    window.innerWidth = 800;
  });

  it('forces the rail, controls and all', () => {
    mount();
    expect(state()).toBe('rail');
    expect(pin()).toBeNull();
  });

  it('outranks even the pin', () => {
    storage.setItem(PIN_KEY, '1');
    mount();
    expect(state()).toBe('rail');
  });

  it('refuses to peek — there is no room to open into', () => {
    mount();
    hoverFor(PEEK_DELAY_MS);
    expect(state()).toBe('rail');
  });

  it('refuses a focus peek too', () => {
    mount();
    fireEvent.focus(navlink());
    expect(state()).toBe('rail');
  });

  it('gives the brand mark its OTHER job — an expand here could never work', () => {
    // the width overrules every preference, so a mark offering to expand would
    // be a button that visibly does nothing. Navigating at least works.
    const onNavigate = vi.fn();
    mount({ brandHref: HOME, onNavigate });
    expect(markExpand()).toBeNull();
    fireEvent.click(markHome()!);
    expect(onNavigate).toHaveBeenCalledWith(HOME);
    expect(state()).toBe('rail');
  });
});

describe('reaching a rail by keyboard', () => {
  // Focus alone opens it, without needing to find the brand mark first — the
  // mark is one press, but landing anywhere on the rail should already show you
  // what you are choosing between. A focus only counts while the KEYBOARD is
  // driving, so each of these tabs first — exactly as a keyboard user arrives.
  const collapse = unpinAndLeave;
  const focusIn = (el: HTMLElement) =>
    act(() => {
      fireEvent.keyDown(window, { key: 'Tab' });
      el.focus();
    });
  const focusOut = () => act(() => (document.activeElement as HTMLElement | null)?.blur());

  it('opens it as soon as focus lands, without the pointer’s wait', () => {
    mount();
    collapse();
    focusIn(navlink());
    expect(state()).toBe('peek'); // no timer advanced
  });

  it('shuts it again when focus leaves the sidebar', () => {
    mount();
    collapse();
    focusIn(navlink());
    focusOut();
    expect(state()).toBe('rail');
  });

  it('stays open while focus moves BETWEEN its own links', () => {
    // React's onBlur is focusout: it fires on every internal move, and taking
    // it at face value would shut the rail between each pair of links.
    mount();
    collapse();
    const [first, second] = [...document.querySelectorAll('.px-navlink')] as HTMLElement[];
    focusIn(first!);
    focusIn(second!);
    expect(state()).toBe('peek');
  });

  it('ignores focus that arrived by press rather than by Tab', () => {
    // a press focuses whatever it lands on; treating that as a keyboard visit
    // would let a click on the pin — or on a nav link — hold the rail open
    // long after the pointer had gone
    mount();
    collapse();
    fireEvent.mouseDown(window);
    act(() => navlink().focus());
    expect(state()).toBe('rail');
  });

  it('lets the keyboard pin what it opened', () => {
    mount();
    collapse();
    focusIn(navlink());
    fireEvent.click(pin()!);
    focusOut();
    expect(state()).toBe('open');
  });
});

describe('the nav, short of room', () => {
  // jsdom lays nothing out, so the three numbers the scroll cue reads are set by hand.
  const nav = () => document.querySelector('.px-nav') as HTMLElement;
  function metrics(el: HTMLElement, m: { scrollTop: number; clientHeight: number; scrollHeight: number }) {
    for (const [k, v] of Object.entries(m)) Object.defineProperty(el, k, { configurable: true, value: v });
  }
  const fade = () => ({
    top: nav().style.getPropertyValue('--px-fade-top'),
    bot: nav().style.getPropertyValue('--px-fade-bot'),
  });

  it('has no fade at all when everything fits', () => {
    mount();
    metrics(nav(), { scrollTop: 0, clientHeight: 600, scrollHeight: 600 });
    fireEvent.scroll(nav());
    expect(fade()).toEqual({ top: '0px', bot: '0px' });
  });

  it('fades the bottom edge only, at the top of a list that overflows', () => {
    mount();
    metrics(nav(), { scrollTop: 0, clientHeight: 300, scrollHeight: 600 });
    fireEvent.scroll(nav());
    expect(fade()).toEqual({ top: '0px', bot: '44px' });
  });

  it('fades both edges in the middle, and only the top once the bottom is reached', () => {
    mount();
    metrics(nav(), { scrollTop: 120, clientHeight: 300, scrollHeight: 600 });
    fireEvent.scroll(nav());
    expect(fade()).toEqual({ top: '44px', bot: '44px' });
    metrics(nav(), { scrollTop: 300, clientHeight: 300, scrollHeight: 600 });
    fireEvent.scroll(nav());
    expect(fade()).toEqual({ top: '44px', bot: '0px' });
  });

  it('re-reads when the window is resized', () => {
    mount();
    metrics(nav(), { scrollTop: 0, clientHeight: 300, scrollHeight: 600 });
    fireEvent(window, new Event('resize'));
    expect(fade().bot).toBe('44px');
    metrics(nav(), { scrollTop: 0, clientHeight: 700, scrollHeight: 600 });
    fireEvent(window, new Event('resize'));
    expect(fade().bot).toBe('0px');
  });
});