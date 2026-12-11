/**
 * A part of the task card that scrolls without a scroll bar: the end with more
 * behind it fades out instead (`useScrollFade`, `.px-td-fade` in theme.css).
 * With nothing to scroll it is an ordinary box.
 */
import { useRef, type ReactNode } from 'react';

import { useScrollFade } from './useScrollFade';

export function Fading({ className = '', fadePx = 32, children }: { className?: string; fadePx?: number; children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const scroller = useScrollFade<HTMLDivElement>(fadePx, host);
  return (
    <div ref={host} className={`px-td-fade ${className}`.trim()}>
      <div ref={scroller} className="px-td-fade-in">
        {children}
      </div>
    </div>
  );
}
