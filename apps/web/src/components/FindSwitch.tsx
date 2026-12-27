/**
 * The switch in Tasks' capture bar between capturing (off) and searching (on). It looks like
 * the app's segmented controls, with icons for words: the pill sits on what the bar does now,
 * a to-do list while capturing and a magnifier while searching, beside a ghost of the other.
 * The solid icon is one drawing that rides on the pill and turns from one into the other as
 * it slides: the middle row's bullet grows into the lens, that row's line swings down into the
 * handle, and the rows above and below fold into it (theme.css `.px-findsw`).
 *
 * Both ends match the shared `list` and `search` icons. The lens and handle are a unit
 * circle and a unit line, placed by transforms, so `non-scaling-stroke` keeps their
 * stroke even as they stretch.
 */
import { Ic } from '@prisms/ui';

import { tr } from '../terms';

export function FindSwitch({ on, onToggle }: { on: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={tr('Search tasks')}
      title={on ? 'Back to capture (Esc)' : tr('Search tasks')}
      className={`px-findsw${on ? ' px-findsw--on' : ''}`}
      data-testid="task-find-toggle"
      onMouseDown={(e) => e.preventDefault()} // the caret stays in the bar
      onClick={onToggle}
    >
      <Ic name="list" className="px-findsw-ghost px-findsw-ghost--list" />
      <Ic name="search" className="px-findsw-ghost px-findsw-ghost--search" />
      <span className="px-findsw-face">
        <svg className="px-findsw-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle className="px-findsw-lens" r="1" vectorEffect="non-scaling-stroke" />
          <path className="px-findsw-handle" d="M0 0H1" vectorEffect="non-scaling-stroke" />
          <g className="px-findsw-row px-findsw-row--up"><circle cx="4" cy="6" r="1.2" /><path d="M9 6h12" /></g>
          <g className="px-findsw-row px-findsw-row--down"><circle cx="4" cy="18" r="1.2" /><path d="M9 18h12" /></g>
        </svg>
      </span>
    </button>
  );
}