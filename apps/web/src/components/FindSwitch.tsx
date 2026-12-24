/**
 * The rocker switch in Tasks' capture bar between capturing (off) and searching (on). One
 * half is pressed in; the other stands up and wears the icon, so it is the half to press
 * next. The icon is one drawing, a magnifier when off and a to-do list when on, that
 * crosses over and turns from one into the other as the rocker tips: the lens shrinks into
 * the middle row's bullet, the handle swings flat into that row's line, and the rows above
 * and below open out of it (theme.css `.px-findsw`). The pressed-in half shows a ghost of
 * the icon not in use.
 *
 * Both ends match the shared `search` and `list` icons. The lens and handle are a unit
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
      <span className="px-findsw-plate" />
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