/**
 * The project picker's list (ProjectPicker): projects under their visions, a field on
 * top that narrows them to what you type, and "+ New project" at the foot. Only the
 * rows between scroll, so both stay put, and a vision's name stays at the top while its
 * projects go by under it, blurred. The + on that name starts a project in that vision;
 * it is a shortcut for the pointer, the keyboard has the foot.
 *
 * It wears the app's dropdown (`Select`'s rows). The keyboard stays in
 * the field: ↑/↓ move the lit row, Enter picks it. When nothing has that name, Enter
 * — or the foot — starts a new project already called that. A handful of projects
 * needs no search, so the field only shows past `SEARCH_FROM`.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

import { Ic, visionColorOf, visionHex } from '@prisms/ui';

import { bestPick, filterPickGroups, isPickName, type ProjectPickGroup } from '../project-pick-groups';
import { tr } from '../terms';
import { useScrollFade } from './useScrollFade';
import { NoVisionMark, VisionMark } from './VisionMark';

/** How many rows it takes before the list gets a search field. */
const SEARCH_FROM = 7;
/** Space kept between the lit row and the list's ends, px: clear of the vision's name and the fade. */
const KEEP = 34;

/** A scroller with no scroll bar, its ends fading; the wheel never carries on into the page. */
export function PickScroll({ children, listRef }: { children: ReactNode; listRef?: { current: HTMLDivElement | null } }) {
  const host = useRef<HTMLDivElement>(null);
  const ref = useScrollFade<HTMLDivElement>(28, host);
  // (paired with `overscroll-behavior: contain`, which not every engine applies to a list at its end)
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      const max = el.scrollHeight - el.clientHeight;
      if (max <= 1) return;
      const d = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaMode === 2 ? e.deltaY * el.clientHeight : e.deltaY;
      if ((d < 0 && el.scrollTop <= 0) || (d > 0 && el.scrollTop + el.clientHeight >= el.scrollHeight - 1)) e.preventDefault();
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [ref]);
  return (
    <div ref={host} className="px-td-fade px-ppl-scroll">
      <div
        ref={(el) => {
          ref.current = el;
          if (listRef) listRef.current = el;
        }}
        className="px-td-fade-in"
      >
        {children}
      </div>
    </div>
  );
}

export function ProjectPickList({
  groups,
  value,
  none,
  onPick,
  onNew,
  testId,
}: {
  groups: readonly ProjectPickGroup[];
  value: string;
  /** A first choice that clears the value (''); gone while searching. */
  none?: { label: string; hint?: string };
  onPick: (id: string) => void;
  /** Start a new project, with a name to begin from and the vision it is for; omit to not offer it. */
  onNew?: (name: string, visionId?: string) => void;
  testId?: string;
}) {
  const [query, setQuery] = useState('');
  const searchable = groups.reduce((n, g) => n + g.rows.length, 0) >= SEARCH_FROM;
  const shown = useMemo(() => filterPickGroups(groups, query), [groups, query]);
  const flat = useMemo(() => shown.flatMap((g) => g.rows), [shown]);
  const typed = query.trim();
  /** What can be picked, top to bottom: '' is `none`. */
  const picks = useMemo(() => [...(none && typed === '' ? [''] : []), ...flat.map((r) => r.target.id)], [none, typed, flat]);
  const [active, setActive] = useState(() => Math.max(0, picks.indexOf(value)));
  const lit = Math.min(active, picks.length - 1);
  const newName = typed !== '' && !isPickName(groups, typed) ? typed : '';

  const listId = useId();
  const keys = useRef<HTMLElement | null>(null);
  const scroller = useRef<HTMLDivElement | null>(null);

  // The keyboard goes to the search field, or to the rows when there is none. On a
  // touch screen always to the rows: focusing the field would bring up the keyboard.
  useEffect(() => {
    const touch = typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
    (touch ? (scroller.current?.querySelector<HTMLElement>('[role="listbox"]') ?? null) : keys.current)?.focus({ preventScroll: true });
  }, []);

  /** Bring a row into view, scrolling the list only (scrollIntoView would move the page too). */
  const reveal = (i: number) => {
    const list = scroller.current;
    const row = list?.querySelector<HTMLElement>(`[data-i="${i}"]`);
    if (!list || !row) return;
    // offsets, not rects: the popover is still scaling up when it opens on the current choice
    const top = row.offsetTop - list.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top - KEEP < list.scrollTop) list.scrollTop = top - KEEP;
    else if (bottom + KEEP > list.scrollTop + list.clientHeight) list.scrollTop = bottom + KEEP - list.clientHeight;
  };
  // it opens on the current choice
  useLayoutEffect(() => {
    if (value !== '') reveal(lit);
  }, []);

  const move = (to: number) => {
    const i = Math.max(0, Math.min(picks.length - 1, to));
    setActive(i);
    reveal(i);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') move(lit + 1);
    else if (e.key === 'ArrowUp') move(lit - 1);
    else if (e.key === 'Home' && !searchable) move(0);
    else if (e.key === 'End' && !searchable) move(picks.length - 1);
    else if (e.key === 'Enter') {
      const to = picks[lit];
      if (to !== undefined) onPick(to);
      else if (newName) onNew?.(newName);
    } else return;
    e.preventDefault();
  };

  const litId = lit >= 0 ? `${listId}-${lit}` : undefined;
  let i = picks.length - flat.length - 1;
  const noneOn = value === '';
  /** Projects with no vision at all, and no others, need no heading. */
  const headed = groups.some((g) => g.vision !== null);
  return (
    <>
      {searchable && (
        <label className="px-ppl-find">
          <Ic name="search" />
          <input
            ref={(el) => {
              keys.current = el;
            }}
            type="text"
            role="combobox"
            aria-expanded
            aria-autocomplete="list"
            aria-controls={listId}
            aria-activedescendant={litId}
            aria-label={tr('Find a project')}
            placeholder={tr('Find a project')}
            autoComplete="off"
            spellCheck={false}
            maxLength={200}
            data-testid={testId ? `${testId}-find` : undefined}
            value={query}
            onChange={(e) => {
              const q = e.target.value;
              setQuery(q);
              setActive(q.trim() === '' ? 0 : bestPick(filterPickGroups(groups, q).flatMap((g) => g.rows), q));
              if (scroller.current) scroller.current.scrollTop = 0;
            }}
            onKeyDown={onKeyDown}
          />
        </label>
      )}
      <PickScroll listRef={scroller}>
        <div
          id={listId}
          ref={(el) => {
            if (!searchable) keys.current = el;
          }}
          role="listbox"
          aria-label={tr('Project')}
          aria-activedescendant={litId}
          tabIndex={-1}
          className="px-ppl-rows"
          onKeyDown={onKeyDown}
        >
          {none && typed === '' && (
            <div
              id={`${listId}-0`}
              role="option"
              aria-selected={noneOn}
              data-i={0}
              data-testid={testId ? `${testId}-opt-none` : undefined}
              className={`px-sel-opt${lit === 0 ? ' px-sel-opt--lit' : ''}${noneOn ? ' px-sel-opt--on' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onPointerMove={() => lit !== 0 && setActive(0)}
              onClick={() => onPick('')}
            >
              <NoVisionMark />
              <span className="px-sel-opt-name">{none.label}</span>
              {noneOn ? <Ic name="check" /> : none.hint && <span className="px-ppl-sub">{none.hint}</span>}
            </div>
          )}
          {shown.map((g) => (
            <div key={g.vision?.id ?? 'none'} role="group" aria-label={g.vision?.title ?? tr('Other projects')} className="px-sel-group">
              {headed && (
                <div className="px-ppl-head" aria-hidden="true">
                  {g.vision && <VisionMark hex={visionHex(visionColorOf(g.vision))} />}
                  <span>{g.vision?.title ?? tr('Other projects')}</span>
                  {onNew && g.vision && (
                    <button
                      type="button"
                      tabIndex={-1}
                      className="px-ppl-plus"
                      title={`${tr('New project')} in ${g.vision.title}`}
                      data-testid={testId ? `${testId}-new-in-${g.vision.id}` : undefined}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => onNew(newName, g.vision!.id)}
                    >
                      <Ic name="plus" />
                    </button>
                  )}
                </div>
              )}
              {g.rows.map(({ target, project }) => {
                i += 1;
                const at = i;
                const on = target.id === value;
                // under its project's own row, a milestone needs only the indent; found alone, it says whose it is
                const child = project !== null && g.rows.some((r) => r.project === null && r.target.title === project);
                return (
                  <div
                    key={target.id}
                    id={`${listId}-${at}`}
                    role="option"
                    aria-selected={on}
                    data-i={at}
                    data-testid={testId ? `${testId}-opt-${target.id}` : undefined}
                    title={target.title}
                    className={[
                      'px-sel-opt',
                      headed && 'px-sel-opt--in',
                      child && 'px-ppl-child',
                      at === lit && 'px-sel-opt--lit',
                      on && 'px-sel-opt--on',
                    ]
                      .filter(Boolean)
                      .join(' ')}
                    onMouseDown={(e) => e.preventDefault()} // the keyboard stays where it is
                    onPointerMove={() => at !== lit && setActive(at)}
                    onClick={() => onPick(target.id)}
                  >
                    <span className="px-sel-opt-name">{target.title}</span>
                    {target.type === 'milestone' && <span className="px-ppl-sub">{child || project === null ? tr('task group') : project}</span>}
                    {on && <Ic name="check" />}
                  </div>
                );
              })}
            </div>
          ))}
          {flat.length === 0 && <p className="px-ppl-none">{typed === '' ? tr('No projects yet') : `${tr('No project called')} “${typed}”`}</p>}
        </div>
      </PickScroll>
      {onNew && (
        <button type="button" className="px-ppl-new" data-testid={testId ? `${testId}-new-open` : undefined} onClick={() => onNew(newName)}>
          <Ic name="plus" />
          <span>
            {tr('New project')}
            {newName !== '' && ` “${newName}”`}
          </span>
        </button>
      )}
    </>
  );
}
