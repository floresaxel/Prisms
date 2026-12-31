/**
 * "+ Add …" that is also a search: a field that, once clicked or focused, lists
 * everything it can add, and narrows that list to what you type. Every word you
 * type has to appear in a choice's name; names that start with it come first.
 *
 * ↑/↓ move through the list, Enter adds the one lit, Escape shuts the list (a
 * second Escape leaves the field). Picking keeps the list open and empties the
 * search, so several can be added in a row. The list scrolls without a bar: the
 * end with more behind it fades (`useScrollFade`).
 */
import { useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import { Ic } from '@prisms/ui';

import { useScrollFade } from './useScrollFade';

export interface SearchPickOption {
  readonly id: string;
  readonly label: string;
  /** Drawn before the name (a project's door, a milestone's diamond). */
  readonly lead?: ReactNode;
}

/** The options that match `query`, best first: name starts with it, then a word does, then anywhere. */
export function searchOptions<T extends SearchPickOption>(options: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...options];
  const words = q.split(/\s+/);
  const rank = (label: string) => {
    const l = label.toLowerCase();
    if (!words.every((w) => l.includes(w))) return -1;
    if (l.startsWith(q)) return 0;
    if (l.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(words[0]!))) return 1;
    return 2;
  };
  return options
    .map((o, i) => ({ o, i, r: rank(o.label) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.o);
}

export function SearchPick({
  options,
  placeholder,
  label,
  testId,
  onPick,
  nothing = 'Nothing left to add',
  autoFocus,
}: {
  options: readonly SearchPickOption[];
  placeholder: string;
  label: string;
  testId: string;
  onPick: (id: string) => void;
  /** Said in the list when there is nothing to add at all. */
  nothing?: string;
  /** Takes the typing, its list open, as soon as it is shown. */
  autoFocus?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();
  const shown = useMemo(() => searchOptions(options, query), [options, query]);
  const lit = shown.length ? Math.min(active, shown.length - 1) : -1;

  const pick = (id: string) => {
    onPick(id);
    setQuery('');
    setActive(0);
  };

  return (
    <div className={`px-spick${open ? ' px-spick--open' : ''}`}>
      <label className="px-spick-field">
        <Ic name={open ? 'search' : 'plus'} />
        <input
          type="text"
          role="combobox"
          aria-label={label}
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={open && lit >= 0 ? `${listId}-${lit}` : undefined}
          autoFocus={autoFocus}
          autoComplete="off"
          spellCheck={false}
          data-testid={testId}
          placeholder={open ? 'Type to search…' : placeholder}
          value={query}
          onFocus={() => setOpen(true)}
          onClick={() => setOpen(true)}
          onBlur={() => {
            setOpen(false);
            setQuery('');
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              if (!open) return setOpen(true);
              const n = shown.length;
              if (n) setActive((lit + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              if (open && lit >= 0) pick(shown[lit]!.id);
              else setOpen(true);
            } else if (e.key === 'Escape') {
              e.stopPropagation();
              if (open) {
                e.preventDefault();
                setOpen(false);
                setQuery('');
              } else e.currentTarget.blur();
            }
          }}
        />
      </label>
      {open && (
        <PickList
          id={listId}
          label={label}
          testId={testId}
          shown={shown}
          lit={lit}
          empty={options.length ? `Nothing called “${query.trim()}”` : nothing}
          onLight={setActive}
          onPick={pick}
        />
      )}
    </div>
  );
}

/** The open list. Its own component so the scroll fade attaches as it mounts. */
function PickList({
  id,
  label,
  testId,
  shown,
  lit,
  empty,
  onLight,
  onPick,
}: {
  id: string;
  label: string;
  testId: string;
  shown: readonly SearchPickOption[];
  lit: number;
  empty: string;
  onLight: (i: number) => void;
  onPick: (id: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const list = useScrollFade<HTMLDivElement>(28, host);
  // the lit choice stays in view as the arrows move it
  useLayoutEffect(() => {
    if (lit < 0) return;
    list.current?.querySelector<HTMLElement>(`[data-i="${lit}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [lit, list]);
  return (
    <div ref={host} className="px-td-fade px-spick-pop">
      <div ref={list} id={id} role="listbox" aria-label={label} className="px-td-fade-in" data-testid={`${testId}-list`}>
        {shown.map((o, i) => (
          <div
            key={o.id}
            id={`${id}-${i}`}
            role="option"
            aria-selected={i === lit}
            data-i={i}
            data-testid={`${testId}-opt-${o.id}`}
            className={`px-spick-opt${i === lit ? ' px-spick-opt--lit' : ''}`}
            // keep the focus in the field, so the list stays open for the next one
            onMouseDown={(e) => e.preventDefault()}
            onMouseMove={() => i !== lit && onLight(i)}
            onClick={() => onPick(o.id)}
          >
            {o.lead}
            <span>{o.label}</span>
          </div>
        ))}
        {shown.length === 0 && <p className="px-spick-none">{empty}</p>}
      </div>
    </div>
  );
}
