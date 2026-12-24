/**
 * The icon on the switch in Tasks' capture bar: one drawing that is a magnifier while
 * capturing and a to-do list while searching, and turns from one into the other. The
 * lens shrinks into the middle row's bullet, the handle swings flat into that row's
 * line, and the rows above and below open out of it (theme.css `.px-findsw`).
 *
 * Both ends match the shared `search` and `list` icons. The lens and handle are a unit
 * circle and a unit line, placed by transforms, so `non-scaling-stroke` keeps their
 * stroke even as they stretch.
 */
export function FindSwitchIcon({ list }: { list: boolean }) {
  return (
    <svg className={`px-findsw${list ? ' px-findsw--list' : ''}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle className="px-findsw-lens" r="1" vectorEffect="non-scaling-stroke" />
      <path className="px-findsw-handle" d="M0 0H1" vectorEffect="non-scaling-stroke" />
      <g className="px-findsw-row px-findsw-row--up"><circle cx="4" cy="6" r="1.2" /><path d="M9 6h12" /></g>
      <g className="px-findsw-row px-findsw-row--down"><circle cx="4" cy="18" r="1.2" /><path d="M9 18h12" /></g>
    </svg>
  );
}