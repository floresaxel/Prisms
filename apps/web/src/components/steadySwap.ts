/**
 * What a swap leaves alone. A page or tab swap blurs out the area it replaces
 * and blurs the new content in (pageSwap.ts, tabSwap.ts). Whatever is EXACTLY
 * the same on both sides, in exactly the same place — a section header, a
 * toolbar, a card both tabs show — should not go out and come back with the
 * rest: it would read as a flicker of something that never changed.
 *
 * Both swaps run on the View Transitions API, so:
 *
 *   1. `scanSteady`, just before the transition starts, fingerprints every
 *      element visible in the swapped area (tag, attributes, text, and its
 *      children's fingerprints, computed bottom-up) and notes where it is.
 *   2. `keepSteady`, inside the update callback once the new content has
 *      committed and settled, walks the new content top-down. An element whose
 *      fingerprint and box match one of the old ones is kept: it gets its own
 *      `view-transition-name` (class `px-keep`, theme.css), so it is drawn live
 *      and unanimated over the swap, and a hole is cut where it stood in the
 *      outgoing snapshot (`clip-path: path(evenodd, …)` in a CSS variable), so
 *      it is not drawn twice. Its children are not looked at again.
 *   3. `releaseSteady` takes the names off when the transition is over.
 *
 * Only elements that sit straight on the swapped area are kept — nothing
 * painted behind them inside it. Over a card that itself changes, the hole
 * would show through to the page while the card fades, so such an element
 * goes out and in with its card (and the card stays whole when it is the same).
 *
 * Fingerprints leave out React's generated ids (`useId`), which differ on every
 * mount, and our own `view-transition-*` styles. A canvas, video or frame can't
 * be compared and is never kept, nor is anything around one.
 */

/** A box in viewport coordinates. Sides nothing cuts are infinite. */
export interface Bounds {
  top: number;
  left: number;
  right: number;
  bottom: number;
}

/** A swapped area: its root, the CSS variable that takes the outgoing snapshot's holes, and the class that marks it unchanged. */
export interface SteadyRoot {
  el: HTMLElement;
  /** e.g. `--px-tab-holes`: set on <html> to the outgoing snapshot's `clip-path`. */
  holesVar: string;
  /** e.g. `px-vt-panel-keep`: set on <html> when the whole area is the same. */
  keepClass: string;
  /** Where the area may show on screen (inside what clips or covers it). */
  bounds: () => Bounds;
}

interface OldRoot {
  root: SteadyRoot;
  rect: DOMRect;
  /** how many elements it held, a cheap first test of "the whole area is the same" */
  count: number;
}

interface OldElement {
  sig: string;
  rect: DOMRect;
}

export interface SteadyScan {
  roots: OldRoot[];
  /** where each old element stood (`boxKey`) → what stood there (fully visible ones only) */
  old: Map<string, OldElement[]>;
  memo: Map<Element, string>;
}

export interface SteadyKeep {
  kept: HTMLElement[];
  vars: string[];
  classes: string[];
}

const KEEP_CLASS = 'px-keep';
const KEEP_PREFIX = 'px-keep-';
/** Past this many elements in one area a swap just blurs, as before: fingerprinting would cost more than it saves. */
const MAX_ELEMENTS = 6000;
/** Up to this many elements an area is also compared whole ("nothing changed"). */
const WHOLE_MAX = 1500;
/** Most elements one swap keeps: each is a snapshot of its own. */
const MAX_KEPT = 40;
/** Boxes this close (px) are the same place. */
const SAME_PX = 0.5;

const NEVER_SAME = new Set(['CANVAS', 'VIDEO', 'AUDIO', 'IFRAME', 'OBJECT', 'EMBED']);
/** Attributes that only point at generated ids. */
const ID_ATTR = new Set([
  'id',
  'for',
  'headers',
  'form',
  'list',
  'aria-controls',
  'aria-labelledby',
  'aria-describedby',
  'aria-owns',
  'aria-activedescendant',
  'aria-details',
  'aria-errormessage',
  'aria-flowto',
]);
/** React's `useId` output (18: `:r1:`, 19.0/19.1: `«r1»`, 19.2: `_r_1_`). */
const REACT_ID = /:r[0-9a-z]+:|«r[0-9a-z]+»|_r_[0-9a-z]+_/g;
const VT_STYLE = /view-transition-[a-z]+\s*:[^;]*;?/g;

let uncomparable = 0;

/** Whether this browser can give each kept element its own unanimated transition. */
export function canKeepSteady(): boolean {
  return typeof CSS !== 'undefined' && typeof CSS.supports === 'function' && CSS.supports('view-transition-class', KEEP_CLASS);
}

/** A short, stable hash of `s` (cyrb53). */
function hash(s: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** The element's fingerprint: what it looks like, children included, without the ids React makes up per mount. */
function fingerprint(el: Element, memo: Map<Element, string>): string {
  const known = memo.get(el);
  if (known !== undefined) return known;
  let out: string;
  if (NEVER_SAME.has(el.tagName)) {
    out = `!${++uncomparable}`;
  } else {
    const tag = el.tagName;
    let s = tag;
    const attrs = el.attributes;
    for (let i = 0; i < attrs.length; i++) {
      const a = attrs[i]!;
      const name = a.name;
      if (ID_ATTR.has(name)) continue;
      let v = a.value;
      // (the replaces are the costly part, and nearly every value has nothing for them)
      if (name === 'style' && v.includes('view-transition')) v = v.replace(VT_STYLE, '');
      if (v.includes('r') && (v.includes(':') || v.includes('«') || v.includes('_'))) v = v.replace(REACT_ID, '#');
      s += ` ${name}=${v}`;
    }
    if (tag === 'INPUT') s += `|${(el as HTMLInputElement).value}|${(el as HTMLInputElement).checked}`;
    else if (tag === 'TEXTAREA' || tag === 'SELECT') s += `|${(el as HTMLTextAreaElement).value}`;
    s += '{';
    let stop = false;
    for (let n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 1) {
        const f = fingerprint(n as Element, memo);
        if (f.startsWith('!')) stop = true;
        s += `${f},`;
      } else if (n.nodeType === 3) {
        s += `"${(n as Text).data}",`;
      }
    }
    out = stop ? `!${++uncomparable}` : hash(`${s}}`);
  }
  memo.set(el, out);
  return out;
}

function clipsChildren(el: Element): boolean {
  const { overflowX, overflowY } = getComputedStyle(el);
  return (!!overflowX && overflowX !== 'visible') || (!!overflowY && overflowY !== 'visible');
}

function narrow(b: Bounds, r: Bounds): Bounds {
  return {
    top: Math.max(b.top, r.top),
    left: Math.max(b.left, r.left),
    right: Math.min(b.right, r.right),
    bottom: Math.min(b.bottom, r.bottom),
  };
}

const inside = (r: DOMRect, b: Bounds) => r.top >= b.top - SAME_PX && r.left >= b.left - SAME_PX && r.right <= b.right + SAME_PX && r.bottom <= b.bottom + SAME_PX;
const meets = (r: DOMRect, b: Bounds) => r.bottom > b.top && r.top < b.bottom && r.right > b.left && r.left < b.right;
const sameBox = (a: DOMRect, b: DOMRect) =>
  Math.abs(a.left - b.left) <= SAME_PX && Math.abs(a.top - b.top) <= SAME_PX && Math.abs(a.width - b.width) <= SAME_PX && Math.abs(a.height - b.height) <= SAME_PX;

/** An element whose children are being looked at: they show only inside its box if it clips them. */
interface Around {
  el: Element;
  rect: DOMRect;
  /** Asked of the browser only once something sticks out of the box: a computed style per element was most of a swap's cost. */
  clips: boolean | null;
  up: Around | null;
}

/** Well inside `b`, so that `b` cannot be what cuts it. */
const clear = (r: DOMRect, b: DOMRect) =>
  r.top >= b.top && r.left >= b.left && r.right <= b.right && r.bottom <= b.bottom && r.bottom > b.top && r.top < b.bottom && r.right > b.left && r.left < b.right;

/** `test` holds against every box around the element that clips it. */
function passes(test: (r: DOMRect, b: Bounds) => boolean, rect: DOMRect, bounds: Bounds, around: Around | null): boolean {
  if (!test(rect, bounds)) return false;
  for (let a = around; a; a = a.up) {
    if (clear(rect, a.rect)) continue;
    if ((a.clips ??= clipsChildren(a.el)) && !test(rect, a.rect)) return false;
  }
  return true;
}

/**
 * Visit the visible elements under `root`, top-down. `visit` is told how to ask
 * whether the element shows whole, and returns true to stop at that element (not
 * descend). Elements wholly off screen are skipped, children and all.
 */
function walkVisible(root: HTMLElement, bounds: Bounds, visit: (el: HTMLElement, rect: DOMRect, whole: () => boolean) => boolean): void {
  const queue: Around[] = [{ el: root, rect: root.getBoundingClientRect(), clips: null, up: null }];
  for (let q = 0; q < queue.length; q++) {
    const around = queue[q]!;
    for (let el = around.el.firstElementChild; el; el = el.nextElementSibling) {
      if (!(el instanceof HTMLElement || el instanceof SVGElement)) continue;
      const rect = el.getBoundingClientRect();
      const empty = rect.width === 0 && rect.height === 0;
      // a zero-size box can still hold visible children (absolute, overflow)
      if (!empty && !passes(meets, rect, bounds, around)) continue;
      if (!empty && el instanceof HTMLElement && visit(el, rect, () => passes(inside, rect, bounds, around))) continue;
      if (el.firstElementChild) queue.push({ el, rect, clips: null, up: around });
    }
  }
}

/** The element draws something of its own behind what is in it. */
function painted(el: HTMLElement): boolean {
  const cs = getComputedStyle(el);
  if (cs.backgroundImage && cs.backgroundImage !== 'none') return true;
  const bg = cs.backgroundColor;
  if (bg && bg !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(bg)) return true;
  return !!cs.backdropFilter && cs.backdropFilter !== 'none';
}

/** Nothing painted behind `el` inside `root` (its ancestors up to and with the root draw no background). `known`: answers already had. */
function onBareGround(el: HTMLElement, root: HTMLElement, known: Map<HTMLElement, boolean>): boolean {
  for (let a: HTMLElement | null = el.parentElement; a; a = a.parentElement) {
    let p = known.get(a);
    if (p === undefined) known.set(a, (p = painted(a)));
    if (p) return false;
    if (a === root) return true;
  }
  return false;
}

/** A header frozen at the top of the scroll box, over the panel scrolling under it (Tasks). */
const FROZEN_TOP = '.px-tasks-top';

/**
 * The part of the screen `panel` may show in, in viewport coordinates: inside
 * every box that clips or scrolls it, and under a frozen header (infinite where
 * nothing cuts it). The frozen header only counts when it is outside the panel:
 * inside (a whole page swapping), it is part of what swaps.
 */
export function visibleBounds(panel: HTMLElement): Bounds {
  let top = -Infinity;
  let left = -Infinity;
  let right = Infinity;
  let bottom = Infinity;
  for (let el = panel.parentElement; el && el !== document.body; el = el.parentElement) {
    if (!clipsChildren(el)) continue;
    const box = el.getBoundingClientRect();
    top = Math.max(top, box.top);
    left = Math.max(left, box.left);
    right = Math.min(right, box.right);
    bottom = Math.min(bottom, box.bottom);
    const frozen = el.querySelector(FROZEN_TOP);
    if (frozen && !frozen.contains(panel) && !panel.contains(frozen)) top = Math.max(top, frozen.getBoundingClientRect().bottom);
  }
  return { top, left, right, bottom };
}

/**
 * The same part of the screen as a `clip-path` on `panel`'s own box. Sides
 * nothing cuts come out negative, leaving room for what overflows the panel (a
 * blur, a wider outgoing tab). `none` when nothing clips it.
 */
export function visibleClip(panel: HTMLElement): string {
  const { top, left, right, bottom } = visibleBounds(panel);
  if (top === -Infinity) return 'none';
  const p = panel.getBoundingClientRect();
  return `inset(${top - p.top}px ${p.right - right}px ${p.bottom - bottom}px ${left - p.left}px)`;
}

function viewport(): Bounds {
  return { top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight };
}

function within(b: Bounds): Bounds {
  return narrow(viewport(), b);
}

/**
 * Before the swap: fingerprint what is visible in each area. Null when there is
 * nothing to keep with (the browser can't, or an area is too big to compare).
 */
export function scanSteady(roots: Array<SteadyRoot | null>): SteadyScan | null {
  if (!canKeepSteady()) return null;
  const live = roots.filter((r): r is SteadyRoot => !!r && r.el.isConnected);
  if (live.length === 0) return null;
  const counts = live.map((r) => r.el.getElementsByTagName('*').length);
  if (counts.some((n) => n > MAX_ELEMENTS)) return null;
  const memo = new Map<Element, string>();
  const old = new Map<string, OldElement[]>();
  const scanned: OldRoot[] = [];
  live.forEach((root, i) => {
    const count = counts[i]!;
    scanned.push({ root, rect: root.el.getBoundingClientRect(), count });
    // the whole area's own fingerprint, for "nothing changed" (small areas only: a big one never comes back whole)
    if (count <= WHOLE_MAX) fingerprint(root.el, memo);
    walkVisible(root.el, within(root.bounds()), (el, rect, whole) => {
      if (whole()) {
        const sig = fingerprint(el, memo);
        if (!sig.startsWith('!')) {
          const key = boxKey(rect);
          const at = old.get(key);
          if (at) at.push({ sig, rect });
          else old.set(key, [{ sig, rect }]);
        }
      }
      return false;
    });
  });
  return { roots: scanned, old, memo };
}

/** Where a box stands, to the pixel: only elements that line up with an old one are fingerprinted after the swap. */
function boxKey(r: DOMRect): string {
  return `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}`;
}

/** An even-odd path that keeps everything but `holes` (boxes relative to `origin`). */
function holesPath(holes: DOMRect[], origin: DOMRect): string {
  const far = 100000;
  let d = `M${-far} ${-far}H${far}V${far}H${-far}Z`;
  for (const h of holes) {
    const x = h.left - origin.left;
    const y = h.top - origin.top;
    d += `M${x} ${y}h${h.width}v${h.height}h${-h.width}Z`;
  }
  return `path(evenodd, "${d}")`;
}

/**
 * After the new content has committed (inside the transition's update
 * callback): keep what is the same, in the same place. Returns what to undo.
 * Everything is measured first and written at the end: a write in between would
 * have the browser work the page's styles out again for the next measure.
 */
export function keepSteady(scan: SteadyScan | null): SteadyKeep {
  const result: SteadyKeep = { kept: [], vars: [], classes: [] };
  if (!scan) return result;
  const html = document.documentElement;
  // the new side's own fingerprints: a node React kept across the swap has new content now
  const memo = new Map<Element, string>();
  const ground = new Map<HTMLElement, boolean>();
  const cut: { holesVar: string; path: string }[] = [];
  for (const { root, rect: oldRect, count: oldCount } of scan.roots) {
    if (!root.el.isConnected) continue;
    const count = root.el.getElementsByTagName('*').length;
    if (count > MAX_ELEMENTS) continue;
    const oldSig = scan.memo.get(root.el);
    // the whole area is the same: it does not swap at all
    if (
      count === oldCount &&
      oldSig !== undefined &&
      !oldSig.startsWith('!') &&
      sameBox(root.el.getBoundingClientRect(), oldRect) &&
      fingerprint(root.el, memo) === oldSig
    ) {
      result.classes.push(root.keepClass);
      continue;
    }
    const holes: DOMRect[] = [];
    walkVisible(root.el, within(root.bounds()), (el, rect, whole) => {
      if (result.kept.length >= MAX_KEPT) return true;
      const at = scan.old.get(boxKey(rect));
      if (!at) return false;
      const sig = fingerprint(el, memo);
      const i = at.findIndex((o) => o.sig === sig && sameBox(o.rect, rect));
      if (i < 0 || !whole() || !onBareGround(el, root.el, ground)) return false;
      at.splice(i, 1);
      result.kept.push(el);
      holes.push(rect);
      return true;
    });
    if (holes.length > 0) cut.push({ holesVar: root.holesVar, path: holesPath(holes, oldRect) });
  }
  result.kept.forEach((el, i) => {
    el.style.setProperty('view-transition-name', `${KEEP_PREFIX}${i}`);
    el.style.setProperty('view-transition-class', KEEP_CLASS);
  });
  for (const { holesVar, path } of cut) {
    html.style.setProperty(holesVar, path);
    result.vars.push(holesVar);
  }
  for (const c of result.classes) html.classList.add(c);
  return result;
}

/** When the transition is over: take the names, holes and classes off again. */
export function releaseSteady(keep: SteadyKeep | null): void {
  if (!keep) return;
  const html = document.documentElement;
  for (const el of keep.kept) {
    el.style.removeProperty('view-transition-name');
    el.style.removeProperty('view-transition-class');
  }
  for (const v of keep.vars) html.style.removeProperty(v);
  for (const c of keep.classes) html.classList.remove(c);
  keep.kept = [];
  keep.vars = [];
  keep.classes = [];
}
