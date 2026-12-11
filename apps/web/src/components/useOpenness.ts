/**
 * How open each id is, from 0 to 1, easing toward `open`: what Plan › Roadmap ›
 * Flow draws an opening or closing card at. Driven here rather than by CSS so a
 * card's height and the SVG links that leave its rows move together, frame by
 * frame (a path's `d` can't be counted on to transition in every webview).
 *
 * One rAF loop for every id, stopped once all of them have arrived. Changing
 * course mid-way starts from where things are, and takes only as long as the
 * distance left. With reduced motion nothing eases. Closed ids (0) are left out.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { prefersReducedMotion } from '../agenda-motion';
import { ease, OPEN } from '../roadmap-open';

interface Tween {
  readonly from: number;
  readonly to: 0 | 1;
  readonly start: number;
  readonly ms: number;
}

export function useOpenness(open: ReadonlySet<string>): ReadonlyMap<string, number> {
  // What is open to begin with is simply there.
  const [values, setValues] = useState<ReadonlyMap<string, number>>(() => new Map([...open].map((id) => [id, 1])));
  const now = useRef(values);
  const tweens = useRef(new Map<string, Tween>());
  const raf = useRef(0);

  useLayoutEffect(() => {
    const publish = (changes: ReadonlyMap<string, number>) => {
      const next = new Map(now.current);
      for (const [id, v] of changes) {
        if (v > 0) next.set(id, v);
        else next.delete(id);
      }
      now.current = next;
      setValues(next);
    };
    const frame = () => {
      const time = performance.now();
      const changes = new Map<string, number>();
      for (const [id, w] of tweens.current) {
        const x = (time - w.start) / w.ms;
        changes.set(id, x >= 1 ? w.to : w.from + (w.to - w.from) * ease(x));
        if (x >= 1) tweens.current.delete(id);
      }
      raf.current = tweens.current.size > 0 ? requestAnimationFrame(frame) : 0;
      publish(changes);
    };

    const still = prefersReducedMotion();
    const start = performance.now();
    const snapped = new Map<string, number>();
    for (const id of new Set([...open, ...now.current.keys(), ...tweens.current.keys()])) {
      const to = open.has(id) ? 1 : 0;
      const from = now.current.get(id) ?? 0;
      const going = tweens.current.get(id);
      if (still || from === to) {
        tweens.current.delete(id);
        if (from !== to) snapped.set(id, to);
      } else if (going?.to !== to) {
        tweens.current.set(id, { from, to, start, ms: OPEN.MS * Math.abs(to - from) });
      }
    }
    if (snapped.size > 0) publish(snapped);
    if (tweens.current.size > 0 && raf.current === 0) raf.current = requestAnimationFrame(frame);
  }, [open]);

  useEffect(
    () => () => {
      cancelAnimationFrame(raf.current);
      raf.current = 0;
    },
    [],
  );

  return values;
}
