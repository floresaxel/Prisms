/**
 * The one sweep behind every "count overlapping time once" total. PURE (§16).
 * Internal to core: not exported from the package.
 */

/** A stretch of time, `endMs` after `startMs`. */
export interface Stretch {
  readonly startMs: number;
  readonly endMs: number;
}

/**
 * How much time the stretches cover, in ms, every instant weighted by the LARGEST
 * weight covering it (so two stretches over the same hour are one hour). An
 * instant whose weights are all ≤ 0 counts nothing.
 *
 * The parts are added up in time order, one per stretch between two neighbouring
 * starts or ends, whatever order the stretches come in: the total is the same to
 * the last bit for the same stretches.
 */
export function coveredMs<T extends Stretch>(stretches: readonly T[], weightOf: (stretch: T) => number): number {
  let inOrder = true;
  for (let i = 1; i < stretches.length && inOrder; i += 1) {
    if (stretches[i]!.startMs < stretches[i - 1]!.startMs) inOrder = false;
  }
  const sorted = inOrder ? stretches : [...stretches].sort((a, b) => a.startMs - b.startMs);
  let total = 0;
  let i = 0;
  while (i < sorted.length) {
    // the run of stretches that overlap one another, from `i` up to `next`
    const first = sorted[i]!;
    let runEnd = first.endMs;
    let next = i + 1;
    while (next < sorted.length && sorted[next]!.startMs < runEnd) {
      runEnd = Math.max(runEnd, sorted[next]!.endMs);
      next += 1;
    }
    if (next === i + 1) {
      const weight = weightOf(first);
      if (weight > 0) total += (first.endMs - first.startMs) * weight;
    } else {
      total = addRun(total, sorted, i, next, weightOf);
    }
    i = next;
  }
  return total;
}

function addRun<T extends Stretch>(
  before: number,
  sorted: readonly T[],
  from: number,
  to: number,
  weightOf: (stretch: T) => number,
): number {
  const bounds: number[] = [];
  for (let i = from; i < to; i += 1) bounds.push(sorted[i]!.startMs, sorted[i]!.endMs);
  bounds.sort((a, b) => a - b);
  let total = before;
  let next = from;
  const running: T[] = [];
  for (let b = 0; b + 1 < bounds.length; b += 1) {
    const lo = bounds[b]!;
    const hi = bounds[b + 1]!;
    if (hi === lo) continue;
    while (next < to && sorted[next]!.startMs <= lo) running.push(sorted[next++]!);
    let largest = 0;
    for (let i = running.length - 1; i >= 0; i -= 1) {
      const stretch = running[i]!;
      if (stretch.endMs <= lo) {
        running[i] = running[running.length - 1]!;
        running.pop();
        continue;
      }
      const weight = weightOf(stretch);
      if (weight > largest) largest = weight;
    }
    if (largest > 0) total += (hi - lo) * largest;
  }
  return total;
}
