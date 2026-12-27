/**
 * The Journal's one Filter button. It opens a searchable list of tags, visions and
 * projects; picking one narrows the list, the calendar and the open day's log.
 * One of each can be on together (a tag inside a project), and picking the one that
 * is on turns it off. The × beside it shows every day again.
 */
import { useRef, useState, type KeyboardEvent } from 'react';

import type { DayLogRef } from '@prisms/core';
import { Ic } from '@prisms/ui';

import type { JournalFilter } from '../journal-filter';
import { tr } from '../terms';
import { AnchorPop } from './AnchorPop';
import { Door } from './Door';

/** What the button says while something is on. */
export function filterLabel(filter: JournalFilter): string {
  const on = [filter.tag && `#${filter.tag}`, filter.vision && (filter.vision.title || '(untitled)'), filter.project && (filter.project.title || '(untitled)')].filter(
    (x): x is string => !!x,
  );
  return on.length === 0 ? 'Filter' : on.length === 1 ? on[0]! : `${on.length} filters`;
}

interface Option {
  key: string;
  label: string;
  hint?: string;
  hex?: string;
  on: boolean;
  pick: () => void;
}

export function JournalFilterMenu({
  filter,
  tags,
  visions,
  projects,
  hexOf,
  hexOfProject,
  patch,
  clear,
}: {
  filter: JournalFilter;
  tags: readonly (readonly [string, number])[];
  visions: readonly DayLogRef[];
  projects: readonly DayLogRef[];
  hexOf: (visionId: string) => string | null;
  hexOfProject: (projectId: string) => string | null;
  patch: (change: Partial<JournalFilter>) => void;
  clear: () => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const active = filter.tag !== null || filter.vision !== null || filter.project !== null;

  const close = (refocus: boolean) => {
    setOpen(false);
    setQuery('');
    if (refocus) anchor.current?.focus();
  };
  const ref = (kind: 'vision' | 'project', r: DayLogRef, hex: string | null): Option => ({
    key: `${kind}-${r.id}`,
    label: r.title || '(untitled)',
    hex: hex ?? 'var(--px-faint)',
    on: filter[kind]?.id === r.id,
    pick: () => patch({ [kind]: filter[kind]?.id === r.id ? null : r }),
  });
  const q = query.trim().toLowerCase();
  const groups: { name: string; options: Option[] }[] = [
    {
      name: 'Tags',
      options: tags.map(([t, n]) => ({ key: `tag-${t}`, label: `#${t}`, hint: String(n), on: filter.tag === t, pick: () => patch({ tag: filter.tag === t ? null : t }) })),
    },
    { name: tr('Visions'), options: visions.map((v) => ref('vision', v, hexOf(v.id))) },
    { name: tr('Projects'), options: projects.map((p) => ref('project', p, hexOfProject(p.id))) },
  ]
    .map((g) => ({ ...g, options: g.options.filter((o) => o.label.toLowerCase().includes(q)) }))
    .filter((g) => g.options.length > 0);

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const options = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    const at = options.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      options[(at + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length]?.focus();
    } else if (e.key === 'Enter' && at < 0) {
      e.preventDefault();
      options[0]?.click();
    }
  }

  return (
    <>
      <button
        ref={anchor}
        type="button"
        className={`px-jn-btn px-jn-filter${active ? ' px-jn-btn--on' : ''}`}
        data-testid="journal-filter"
        title={active ? [filter.tag && `#${filter.tag}`, filter.vision?.title, filter.project?.title].filter(Boolean).join(', ') : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? close(false) : setOpen(true))}
      >
        <Ic name="filter" />
        <span>{filterLabel(filter)}</span>
      </button>
      {active && (
        <button type="button" className="px-jn-ib" data-testid="journal-filter-clear" aria-label="Show every day" title="Show every day" onClick={clear}>
          <Ic name="x" />
        </button>
      )}
      {open && (
        <AnchorPop anchor={anchor} onClose={close} width={280} label="Filter the journal" className="px-pjf-pop px-jn-pop" testId="journal-filter-pop">
          <div onKeyDown={onKeyDown}>
            <input className="px-jn-find" data-first="" data-testid="journal-filter-find" placeholder={tr('A tag, a vision or a project')} aria-label="Find a filter" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
            <div className="px-jn-opts" role="listbox" aria-label="Filters">
              {groups.map((g) => (
                <div key={g.name} role="group" aria-label={g.name}>
                  <div className="px-jn-opt-h">{g.name}</div>
                  {g.options.map((o) => (
                    <button
                      key={o.key}
                      type="button"
                      role="option"
                      aria-selected={o.on}
                      className="px-jn-opt"
                      data-testid={`journal-filter-${o.key}`}
                      onClick={() => {
                        o.pick();
                        close(true);
                      }}
                    >
                      {o.hex && <Door share={1} hex={o.hex} size={14} />}
                      <span>{o.label}</span>
                      {o.on ? <Ic name="check" /> : o.hint && <small>{o.hint}</small>}
                    </button>
                  ))}
                </div>
              ))}
              {groups.length === 0 && <p className="px-jn-none">{q ? 'Nothing matches' : 'Nothing to filter by yet'}</p>}
            </div>
          </div>
        </AnchorPop>
      )}
    </>
  );
}
