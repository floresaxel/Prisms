/**
 * The project picker's list as rows (ProjectPicker with `groups`): projects under
 * their visions, a field on top that narrows them to what you type, and
 * "+ New project" at the foot. Only the rows between scroll, so both stay put.
 *
 * It wears the app's dropdown (`Select`'s rows and headings). The keyboard stays in
 * the field: ↑/↓ move the lit row, Enter picks it. When nothing has that name, Enter
 * — or the foot — starts a new project already called that. A handful of projects
 * needs no search, so the field only shows past `SEARCH_FROM`.
 */
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

import { Ic, visionColorOf, visionHex } from '@prisms/ui';

import { bestPick, filterPickGroups, isPickName, type ProjectPickGroup } from '../project-pick-groups';
import { tr } from '../terms';
import { useScrollFade } from './useScrollFade';
import { VisionMark } from './VisionMark';

/** How many rows it takes before the list gets a search field. */
const SEARCH_FROM = 7;
/** Space kept between the lit row and the list's ends, px: clear of the fade. */
const KEEP = 34;

/** A scroller with no scroll bar, its ends fading; the wheel never carries on into the page. */
export function PickScroll({ children, listRef }: { children: ReactNode; listRef?: { current: HTMLDivElement | null } }) {
  const host = useRef<HTMLDivElement>(null);
  const ref = useScrollFade<HTMLDivElement>(28, host);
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
  onPick,
  onNew,
  testId,
}: {
  groups: readonly ProjectPickGroup[];
  value: string;
  onPick: (id: string) => void;
  /** Start a new project, with a name to begin from; omit to not offer it. */
  onNew?: (name: string) => void;
  testId?: string;
}) {
  const [query, setQuery] = useState('');
  const searchable = groups.reduce((n, g) => n + g.rows.length, 0) >= SEARCH_FROM;
  const shown = useMemo(() => filterPickGroups(groups, query), [groups, query]);
  const flat = useMemo(() => shown.flatMap((g) => g.rows), [shown]);
  const [active, setActive] = useState(() => Math.max(0, flat.findIndex((r) => r.target.id === value)));
  const lit = Math.min(active, flat.length - 1);
  const typed = query.trim();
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
    const i = Math.max(0, Math.min(flat.length - 1, to));
    setActive(i);
    reveal(i);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown') move(lit + 1);
    else if (e.key === 'ArrowUp') move(lit - 1);
    else if (e.key === 'Home' && !searchable) move(0);
    else if (e.key === 'End' && !searchable) move(flat.length - 1);
    else if (e.key === 'Enter') {
      const row = flat[lit];
      if (row) onPick(row.target.id);
      else if (newName) onNew?.(newName);
    } else return;
    e.preventDefault();
  };

  const litId = lit >= 0 ? `${listId}-${lit}` : undefined;
  let i = -1;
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
          {shown.map((g) => (
            <div key={g.vision?.id ?? 'none'} role="group" aria-label={g.vision?.title ?? tr('Other projects')} className="px-sel-group">
              {groups.length > 1 && (
                <div className="px-sel-head" aria-hidden="true">
                  {g.vision && <VisionMark hex={visionHex(visionColorOf(g.vision))} />}
                  <span>{g.vision?.title ?? tr('Other projects')}</span>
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
                      groups.length > 1 && 'px-sel-opt--in',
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
