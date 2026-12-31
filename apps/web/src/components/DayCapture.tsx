/**
 * My Day's capture bar: a line to type in, and once there are words in it, what to do with
 * them: Add, Add and start (a project is needed for that), and the project they go into,
 * which stays picked until you leave My Day. A duration at the end is taken as how long it
 * takes ("Call the bank 15m"), and shown before it is added.
 *
 * What is added is due today. In no project it is an Inbox capture, the same one Tasks lists
 * as Unassigned.
 *
 * Testids: myday-capture-title, myday-capture-add, myday-capture-start,
 * myday-capture-project, myday-capture-takes.
 */
import { memo, useRef, useState, type FormEvent, type RefObject } from 'react';

import { asEpochMillis, initialSortOrder, sortOrderBetween, type FactContext, type Node } from '@prisms/core';
import { Ic, type PrismsCommands } from '@prisms/ui';

import { usePersistedText } from '../drafts';
import { readDuration } from '../myday-page';
import { findPick, type ProjectPickGroup } from '../project-pick-groups';
import { shortMinutes, sortOrderAtEnd } from '../tasks-page';
import { tr } from '../terms';
import { NO_PROJECT_TITLE } from './CaptureClockIn';
import { ProjectPicker, UNASSIGNED_PICK } from './ProjectPicker';
import { TitleLimitRing, titleOverLimit, titleRingShown } from './TitleLimitRing';
import type { NewProjectApi } from './useNewProject';

export const DayCapture = memo(function DayCapture({ input, pickGroups, newProject, lock, facts, captures, commands, onStart, attempt }: {
  input: RefObject<HTMLInputElement | null>;
  pickGroups: readonly ProjectPickGroup[];
  newProject: NewProjectApi | undefined;
  /** Why nothing can be started now, or null. */
  lock: string | null;
  facts: FactContext;
  captures: readonly Node[];
  commands: PrismsCommands;
  onStart: (taskId: string) => void;
  attempt: (run: Promise<unknown>) => void;
}) {
  const [text, setText] = usePersistedText('myday.capture');
  const [to, setTo] = useState('');
  const target = findPick(pickGroups, to)?.row.target ?? null; // (one since gone counts as none)
  const form = useRef<HTMLFormElement>(null);
  const { title, minutes } = readDuration(text);
  const typed = title !== '';
  const over = titleOverLimit(title);
  const noStart = lock ?? (target ? null : tr(NO_PROJECT_TITLE));

  const add = async (start: boolean) => {
    // read "today" at the moment it is added, not off the minute clock: right at the day reset they differ
    const dueDate = facts.today(asEpochMillis(Date.now()));
    if (target) {
      const id = await commands.createTask({ parentId: target.id, title, sortOrder: sortOrderAtEnd(facts.tree, target.id), dueDate, ...(minutes ? { estimateMinutes: minutes } : null) });
      if (start) onStart(id);
      return;
    }
    const last = captures.at(-1)?.sort_order ?? null;
    const id = await commands.createActivity({ title, sortOrder: last === null ? initialSortOrder() : sortOrderBetween(last, null), dueDate });
    if (minutes) await commands.setEstimate(id, minutes);
  };
  const submit = (e: FormEvent | null, start = false) => {
    e?.preventDefault();
    if (!typed || over || (start && noStart !== null)) return;
    attempt(add(start));
    setText('');
    input.current?.focus({ preventScroll: true });
  };

  return (
    <form ref={form} className="px-dy-cap" data-typed={typed || undefined} onSubmit={submit}>
      <span className={`px-capture-title${titleRingShown(title) ? ' px-capture-title--ring' : ''}`}>
        <input
          ref={input}
          data-testid="myday-capture-title"
          autoComplete="off"
          aria-label={tr('Add a task for today')}
          placeholder={tr('Add a task for today')}
          aria-invalid={over || undefined}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Escape') return;
            e.preventDefault();
            e.currentTarget.blur();
          }}
        />
        <TitleLimitRing text={title} testId="myday-capture-title-limit" />
      </span>
      {typed && minutes !== null && <span className="px-dy-takes" data-testid="myday-capture-takes">Takes {shortMinutes(minutes)}</span>}
      <span className="px-dy-capgo" inert={!typed}>
        <button type="submit" className="px-btn px-btn--primary" data-testid="myday-capture-add" disabled={over}>Add</button>
        <button type="button" className="px-btn" data-testid="myday-capture-start" disabled={over || noStart !== null} title={noStart ?? undefined} onClick={() => submit(null, true)}>
          <Ic name="play" className="px-ic px-ic--solid" /> Add and start
        </button>
        <ProjectPicker
          variant="field"
          groups={pickGroups}
          value={target?.id ?? ''}
          onChange={(id) => {
            setTo(id);
            // on to the words again, so Enter adds
            requestAnimationFrame(() => input.current?.focus({ preventScroll: true }));
          }}
          testId="myday-capture-project"
          ariaLabel="Add into"
          title={tr('Which project it goes into. It stays picked until you leave My Day')}
          none={UNASSIGNED_PICK}
          newProject={newProject}
        />
      </span>
    </form>
  );
});
