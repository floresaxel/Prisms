/**
 * What editing a note does to the tasks it names (task-link-mark.ts says which words
 * are a task's, and what an edit did to them):
 *  - their words changed: the task takes them as its title, a moment after the typing;
 *  - their words are gone: it asks whether the task goes too, and keeps it unless told;
 *  - gone and back (Ctrl+Z): a task deleted that way is back as well.
 * Never the other way round: a note is the user's text, and keeps the words it has.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { MAX_TITLE_LENGTH } from '@prisms/core';
import { Modal, useNodeTree, type PrismsCommands } from '@prisms/ui';

import { tr } from '../terms';
import type { TaskTextEdit } from './task-link-mark';

/** How long after the last key a task takes its new title. Leaving the words does it at once. */
const RENAME_MS = 500;
/** A task just made may not be in the tree yet: its title waits this many times, then is dropped. */
const RENAME_TRIES = 10;

export type NoteTaskCommands = Pick<PrismsCommands, 'rename' | 'softDelete' | 'restore'>;

interface Asked {
  tasks: { id: string; title: string; project: string | null }[];
  /** With what was deleted, once it is answered. */
  done: (deleted: readonly string[]) => void;
}

export interface NoteTasks {
  /** The user changed the words of tasks. `focus` gives the writing its keyboard back after a question. */
  onText: (edit: TaskTextEdit, focus: () => void) => void;
  /** The writing was left, or moved on to other words. */
  settle: () => void;
  /** Ask about these tasks, if any is still there; `done` runs in any case. */
  ask: (taskIds: readonly string[], done: (deleted: readonly string[]) => void) => void;
  /** Bring back the ones of these that were deleted from here. */
  restore: (taskIds: readonly string[]) => void;
  dialog: React.ReactNode;
}

export function useNoteTasks(commands: NoteTaskCommands, onToast?: (message: string, undo?: () => void) => void): NoteTasks {
  const tree = useNodeTree();
  const now = useRef({ tree, commands, onToast });
  now.current = { tree, commands, onToast };
  const [asked, setAsked] = useState<Asked | null>(null);

  const s = useRef({
    /** Titles to give, by task. */
    renames: new Map<string, string>(),
    /** Titles given that the tree may not show yet. */
    given: new Map<string, string>(),
    /** A task's words before they began to shrink: what it is called if they shrink to nothing. */
    whole: new Map<string, string>(),
    /** Deleted from here, so that their words coming back brings them back. */
    deleted: new Set<string>(),
    timer: undefined as ReturnType<typeof setTimeout> | undefined,
    tries: 0,
  }).current;

  const rename = useCallback(
    (id: string, text: string): boolean => {
      const title = now.current.tree.byId.get(id)?.title;
      if (title === undefined) return false;
      const next = text.slice(0, MAX_TITLE_LENGTH).trim();
      if (next !== '' && next !== (s.given.get(id) ?? title)) {
        s.given.set(id, next);
        void now.current.commands.rename(id, next);
      }
      return true;
    },
    [s],
  );
  const flush = useCallback(() => {
    clearTimeout(s.timer);
    for (const [id, text] of s.renames) if (rename(id, text)) s.renames.delete(id);
    if (s.renames.size === 0) return;
    if (++s.tries < RENAME_TRIES) s.timer = setTimeout(flush, RENAME_MS);
    else s.renames.clear();
  }, [s, rename]);

  // what the tree shows is not "on its way" any more, whoever renames it next
  useEffect(() => {
    for (const [id, title] of s.given) if (tree.byId.get(id)?.title === title) s.given.delete(id);
  }, [tree, s]);

  const settle = useCallback(() => {
    flush();
    s.whole.clear();
  }, [flush, s]);
  // going to another day, or putting the tab away, a moment after the last key
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', flush);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', flush);
      flush();
      clearTimeout(s.timer);
    };
  }, [flush, s]);

  const restore = useCallback<NoteTasks['restore']>((taskIds) => {
    for (const id of taskIds) if (s.deleted.delete(id)) void now.current.commands.restore(id);
  }, [s]);

  const ask = useCallback<NoteTasks['ask']>((taskIds, done) => {
    const { byId } = now.current.tree;
    const tasks = taskIds.flatMap((id) => {
      const task = byId.get(id);
      return task ? [{ id, title: s.given.get(id) ?? task.title, project: (task.parent_id && byId.get(task.parent_id)?.title) || null }] : [];
    });
    if (tasks.length === 0) done([]);
    else setAsked({ tasks, done });
  }, [s]);

  const onText = useCallback<NoteTasks['onText']>(
    ({ edited, gone, back, cut }, focus) => {
      for (const { id, was, text } of edited) {
        s.whole.set(id, text.length < was.length ? (s.whole.get(id) ?? was) : text);
        s.renames.set(id, text);
      }
      for (const id of gone) {
        const whole = s.whole.get(id);
        s.whole.delete(id);
        s.renames.delete(id);
        if (whole !== undefined) rename(id, whole);
      }
      restore(back);
      if (s.renames.size > 0) {
        clearTimeout(s.timer);
        s.tries = 0;
        s.timer = setTimeout(flush, RENAME_MS);
      }
      // cut is how a line is moved: it comes back where it is pasted
      if (gone.length === 0 || cut) return;
      ask(gone, (ids) => {
        focus();
        if (ids.length === 0) return;
        now.current.onToast?.(tr(ids.length === 1 ? 'Task deleted' : `${ids.length} tasks deleted`), () => restore(ids));
      });
    },
    [s, rename, flush, ask, restore],
  );

  const answer = (del: boolean) => {
    if (!asked) return;
    const ids = del ? asked.tasks.map((t) => t.id) : [];
    setAsked(null);
    for (const id of ids) {
      s.deleted.add(id);
      void now.current.commands.softDelete(id);
    }
    asked.done(ids);
  };

  return { onText, settle, ask, restore, dialog: createPortal(<AskDialog tasks={asked?.tasks ?? []} onAnswer={answer} />, document.body) };
}

function AskDialog({ tasks, onAnswer }: { tasks: Asked['tasks']; onAnswer: (del: boolean) => void }) {
  const keep = useRef<HTMLButtonElement>(null);
  const open = tasks.length > 0;
  // the key still going down in the note (Backspace, Enter) must not answer "delete"
  useEffect(() => {
    if (open) keep.current?.focus();
  }, [open]);
  const one = tasks.length === 1;
  return (
    <Modal
      open={open}
      title={tr(one ? 'Delete the task too?' : `Delete the ${tasks.length} tasks too?`)}
      onClose={() => onAnswer(false)}
      actions={
        <>
          <button ref={keep} type="button" className="px-btn" data-testid="note-task-keep" onClick={() => onAnswer(false)}>{tr(one ? 'Keep the task' : 'Keep the tasks')}</button>
          <button type="button" className="px-btn px-btn--danger" data-testid="note-task-delete" onClick={() => onAnswer(true)}>{tr(one ? 'Delete the task' : 'Delete the tasks')}</button>
        </>
      }
    >
      <div data-testid="note-task-ask">
        <p className="px-modal-sub">{tr(one ? 'You took its words out of the note. The task itself is still there:' : 'You took their words out of the note. The tasks themselves are still there:')}</p>
        <ul className="px-note-gone">
          {tasks.map((t) => (
            <li key={t.id}>
              <b>{t.title}</b>
              {t.project !== null && <span>{t.project}</span>}
            </li>
          ))}
        </ul>
      </div>
    </Modal>
  );
}
