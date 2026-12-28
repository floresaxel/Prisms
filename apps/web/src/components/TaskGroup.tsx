/**
 * A group of tasks on Tasks: its name in the margin and the tasks beside it. The name
 * folds them away. A long group shows its first few and "N more". With `dropProject` a
 * dragged row can be let go on it (useRowDrag).
 *
 * Its rows sit in a plain list on the page: no card and no scrolling of its own, and the
 * name scrolls away with them, as one piece.
 */
import { useRef, type CSSProperties, type ReactNode } from 'react';

import { FlipRows } from '../row-flip';

export interface TaskGroupProps {
  /** On the `<ul>`, where the rows are. */
  listTestId: string;
  title: ReactNode;
  mark?: ReactNode;
  /** The vision, over the first of its projects. */
  over?: string | null;
  note?: ReactNode;
  tone?: 'late' | 'done';
  /** A line above: the start of another vision, day or status. */
  cut?: boolean;
  fold?: { folded: boolean; onToggle: () => void; testId: string; label: string };
  /** Beside the note (Add, Restore roadmap). */
  action?: ReactNode;
  dropProject?: string;
  /** The vision's colour, for the marks on the days (`--tl-c`). */
  hex?: string | null;
  order: readonly string[];
  children: ReactNode;
  /** Under the rows ("3 more"). */
  tail?: ReactNode;
}

export function TaskGroup({ listTestId, title, mark, over, note, tone, cut, fold, action, dropProject, hex, order, children, tail }: TaskGroupProps) {
  const list = useRef<HTMLUListElement>(null);
  const folded = fold?.folded ?? false;
  const name = (
    <>
      <span className="px-tl-gt">
        {mark}
        <span>{title}</span>
      </span>
      {note !== undefined && <span className="px-tl-gn">{note}</span>}
    </>
  );
  return (
    <section className={`px-tl-g${cut ? ' px-tl-g--cut' : ''}${tone ? ` px-tl-g--${tone}` : ''}`} data-drop-project={dropProject} style={hex ? ({ '--tl-c': hex } as CSSProperties) : undefined}>
      <div className={`px-tl-m${mark ? ' px-tl-m--mark' : ''}`}>
        {over && <span className="px-tl-v">{over}</span>}
        {fold ? (
          <button type="button" className="px-tl-gb" data-testid={fold.testId} aria-expanded={!folded} aria-controls={`tl-${listTestId}`} title={fold.label} onClick={fold.onToggle}>
            {name}
          </button>
        ) : (
          <div className="px-tl-gb">{name}</div>
        )}
        {action}
      </div>
      <div className="px-tl-fold" data-folded={folded || undefined}>
        <div inert={folded}>
          <FlipRows enabled orderIds={order} listRef={list}>
            <ul ref={list} id={`tl-${listTestId}`} className="px-tl-rows" data-testid={listTestId}>
              {children}
            </ul>
          </FlipRows>
          {tail}
        </div>
      </div>
    </section>
  );
}
