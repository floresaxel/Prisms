/**
 * FLIP (First, Last, Invert, Play) transition for task rows that change order
 * within a list — notably when a task is pinned to the top or unpinned in My Day
 * and Tasks.
 *
 * Keyed purely on the rendered row order (`orderIds`) and `data-flip-id`
 * attributes on rows, so it works identically regardless of which underlying
 * attribute (`myday_pins`, `tasks_pinned`, or universal `pinned`) caused the
 * order change, never interferes with `row-exit.ts` removals/additions, and
 * respects `prefers-reduced-motion`.
 */
import { Component, type ReactNode, type RefObject } from 'react';

export const FLIP_MS = 280;
export const FLIP_EASE = 'cubic-bezier(0.32, 0.72, 0, 1)';
export const FLIP_CLASS = 'px-trow--flipping';
export const FLIP_LEAD_CLASS = 'px-trow--flip-lead';
const SUB_PREFIX = 'sub-';

function reducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * True iff at least one item present in BOTH `prevIds` and `nextIds` changed its
 * relative position. Pure additions, pure removals (check-offs, deletions,
 * clock-ins), and identical orders all return `false`, so FLIP never collides
 * with `row-exit.ts` entry/exit animations.
 */
export function orderChanged(prevIds: readonly string[], nextIds: readonly string[]): boolean {
  if (prevIds === nextIds) return false; // (the lists keep theirs while it is the same)
  const prevSet = new Set(prevIds);
  const nextSet = new Set(nextIds);
  const commonNext = nextIds.filter((id) => prevSet.has(id));
  let i = 0;
  for (const id of prevIds) {
    if (!nextSet.has(id)) continue;
    if (commonNext[i] !== id) return true;
    i += 1;
  }
  return false;
}

export interface FlipMove {
  deltaY: number;
  lead: boolean;
}

/**
 * Compute per-element vertical offsets (`deltaY = before - after`) for rows that
 * survived in both snapshots and moved by at least 1px. Identifies the primary
 * jumper (`lead`: largest displacement, ties broken in favor of upward moves) so
 * it layers cleanly above shifting neighbors during the slide.
 */
export function planFlipMoves(before: ReadonlyMap<string, number>, after: ReadonlyMap<string, number>): Map<string, FlipMove> {
  const deltas = new Map<string, number>();
  let leadBaseId: string | null = null;
  let leadAbs = 0;
  let leadDelta = 0;

  for (const [id, afterTop] of after) {
    const beforeTop = before.get(id);
    if (beforeTop === undefined) continue;
    const deltaY = Math.round((beforeTop - afterTop) * 10) / 10;
    if (Math.abs(deltaY) < 1) continue;
    deltas.set(id, deltaY);

    if (id.startsWith(SUB_PREFIX)) continue;
    const abs = Math.abs(deltaY);
    if (abs > leadAbs || (abs === leadAbs && deltaY > leadDelta)) {
      leadAbs = abs;
      leadDelta = deltaY;
      leadBaseId = id;
    }
  }

  const moves = new Map<string, FlipMove>();
  for (const [id, deltaY] of deltas) {
    const baseId = id.startsWith(SUB_PREFIX) ? id.slice(SUB_PREFIX.length) : id;
    moves.set(id, { deltaY, lead: leadBaseId !== null && baseId === leadBaseId });
  }
  return moves;
}

interface FlipSnapshot {
  tops: Map<string, number>;
}

export interface FlipRowsProps {
  enabled?: boolean;
  orderIds?: readonly string[];
  swapKey?: string;
  listRef: RefObject<HTMLUListElement | null>;
  children: ReactNode;
}

/**
 * Captures row visual offsets immediately BEFORE React mutates the DOM
 * (`getSnapshotBeforeUpdate`), then inverts and plays smooth WAAPI `translateY`
 * slides in `componentDidUpdate` before the browser paints. Renders no wrapper
 * element of its own so parent-child CSS selectors (`> .px-rows-scroll`) remain
 * intact.
 */
export class FlipRows extends Component<FlipRowsProps> {
  private running: { el: HTMLElement; anim: Animation }[] = [];

  private clearRunning(): void {
    for (const { el, anim } of this.running) {
      el.classList.remove(FLIP_CLASS, FLIP_LEAD_CLASS);
      anim.cancel();
    }
    this.running = [];
  }

  private flipElements(ul: HTMLUListElement): Map<string, HTMLElement> {
    const out = new Map<string, HTMLElement>();
    for (const child of Array.from(ul.children)) {
      if (!(child instanceof HTMLElement)) continue;
      if (child.classList.contains('px-row-ghost')) continue;
      const id = child.dataset.flipId;
      if (id) out.set(id, child);
    }
    return out;
  }

  override getSnapshotBeforeUpdate(prevProps: FlipRowsProps): FlipSnapshot | null {
    if (!this.props.enabled || !prevProps.orderIds || !this.props.orderIds) return null;
    if (prevProps.swapKey !== this.props.swapKey) return null;
    if (!orderChanged(prevProps.orderIds, this.props.orderIds)) return null;
    if (reducedMotion() || typeof Element.prototype.animate !== 'function') return null;
    const ul = this.props.listRef.current;
    if (!ul) return null;

    const ulTop = ul.getBoundingClientRect().top;
    const tops = new Map<string, number>();
    for (const [id, el] of this.flipElements(ul)) {
      tops.set(id, el.getBoundingClientRect().top - ulTop);
    }
    return tops.size > 0 ? { tops } : null;
  }

  override componentDidUpdate(_prevProps: FlipRowsProps, _prevState: unknown, snapshot: FlipSnapshot | null): void {
    // Cancel any previous FLIP before reading final resting rects (getSnapshotBeforeUpdate
    // already captured the mid-flight visual positions so rapid re-pins redirect smoothly).
    this.clearRunning();
    if (!snapshot) return;
    const ul = this.props.listRef.current;
    if (!ul) return;

    const ulTop = ul.getBoundingClientRect().top;
    const elements = this.flipElements(ul);
    const afterTops = new Map<string, number>();
    for (const [id, el] of elements) {
      if (snapshot.tops.has(id)) afterTops.set(id, el.getBoundingClientRect().top - ulTop);
    }

    const moves = planFlipMoves(snapshot.tops, afterTops);
    for (const [id, move] of moves) {
      const el = elements.get(id);
      if (!el) continue;
      el.classList.add(FLIP_CLASS);
      if (move.lead) el.classList.add(FLIP_LEAD_CLASS);
      const anim = el.animate([{ transform: `translateY(${move.deltaY}px)` }, { transform: 'none' }], {
        duration: FLIP_MS,
        easing: FLIP_EASE,
      });
      const item = { el, anim };
      this.running.push(item);
      const cleanup = () => {
        el.classList.remove(FLIP_CLASS, FLIP_LEAD_CLASS);
        this.running = this.running.filter((r) => r !== item);
      };
      anim.onfinish = cleanup;
      anim.oncancel = cleanup;
    }
  }

  override componentWillUnmount(): void {
    this.clearRunning();
  }

  override render(): ReactNode {
    return this.props.children;
  }
}
