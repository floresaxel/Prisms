/**
 * The zoomable box the read-only Roadmap views (Order, Mind map) draw in.
 *
 * The view is laid out once at the box's own width — exactly as it reads at 100% —
 * and then scaled as a whole, so zooming never re-flows it (the Mind map keeps its
 * sides, the Order its columns). A wrapper the size of the scaled view gives the box
 * something to scroll. The gestures live in zoomPan.ts; the owner passes the refs it
 * binds them to.
 *
 * Before the box has been measured (and in jsdom, which never measures) the view
 * lies in the box unscaled, in the same elements, so nothing remounts once it is.
 */
import { useCallback, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';

/** The box's padding top + bottom (theme.css `.px-rb-other`), and room for a sideways scrollbar. */
const PAD_Y = 32 + 16;

export function ZoomStage({
  zoom,
  viewportRef,
  boardRef,
  className,
  testId,
  fill = false,
  children,
}: {
  zoom: number;
  viewportRef: RefObject<HTMLDivElement | null>;
  boardRef: RefObject<HTMLDivElement | null>;
  className?: string;
  testId?: string;
  /** The box fills its container (the roadmap canvas) instead of sizing itself to the view. */
  fill?: boolean;
  children: ReactNode;
}) {
  /** The box's inner width: the width the view is laid out at. */
  const [base, setBase] = useState(0);
  /** The view's own size at that width (it may run wider, e.g. a long Order). */
  const [size, setSize] = useState({ w: 0, h: 0 });

  const measure = useCallback(() => {
    const b = boardRef.current;
    if (!b) return;
    const w = Math.max(b.offsetWidth, b.scrollWidth);
    const h = Math.max(b.offsetHeight, b.scrollHeight);
    setSize((s) => (s.w === w && s.h === h ? s : { w, h }));
  }, [boardRef]);

  const ro = useRef<ResizeObserver | null>(null);
  useLayoutEffect(() => {
    const vp = viewportRef.current;
    const b = boardRef.current;
    if (!vp || !b || typeof ResizeObserver === 'undefined') return;
    const read = () => {
      const cs = getComputedStyle(vp);
      const w = vp.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
      setBase((x) => (Math.abs(x - w) < 1 ? x : Math.max(0, Math.floor(w))));
    };
    read();
    measure();
    ro.current = new ResizeObserver(() => {
      read();
      measure();
    });
    ro.current.observe(vp);
    ro.current.observe(b);
    return () => ro.current?.disconnect();
  }, [viewportRef, boardRef, measure]);
  // The view can grow sideways without its own box changing (an Order with more steps
  // than fit): check after every render the owner makes.
  useLayoutEffect(measure);

  const staged = base > 0;
  const w = Math.max(base, size.w);
  const h = size.h;
  return (
    <div
      ref={viewportRef}
      className={`px-zp${className ? ` ${className}` : ''}`}
      data-testid={testId}
      data-zoom={Math.round(zoom * 100)}
      // The box keeps the height the view has at 100% (up to 78% of the window),
      // whatever the zoom: zooming in then scrolls instead of stretching the box, so
      // the point under the pointer can stay put.
      style={!fill && staged && h > 0 ? { height: `min(78vh, ${Math.ceil(h) + PAD_Y}px)` } : undefined}
    >
      <div className="px-zp-wrap" style={staged ? { width: w * zoom, height: h * zoom } : undefined}>
        <div
          ref={boardRef}
          className="px-zp-board"
          style={staged ? { position: 'absolute', left: 0, top: 0, width: base, transform: `scale(${zoom})` } : undefined}
        >
          {children}
        </div>
      </div>
    </div>
  );
}
