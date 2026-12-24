/**
 * What drops out of Tasks' capture bar (screens/Tasks.tsx, TasksCaptureForm) once its
 * magnifier is pressed: every task whose title holds the words typed, open, done and
 * recently deleted. The first one is picked, so Enter opens it. With nothing typed yet
 * it offers the newest open tasks. What matches is task-search.ts. A row opens the
 * task's details card, and carries the same check as every other list (or Restore, once
 * deleted).
 *
 * Mounted only while the bar searches, so capturing indexes nothing; the rows are added
 * a few at a time as the list is scrolled.
 *
 * Testids: task-find (the panel), task-find-list, task-find-<id>, task-find-check-<id>,
 * task-find-reopen-<id>, task-find-restore-<id>, task-find-none, task-find-capture.
 */
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react';

import { usePowerSync } from '@powersync/react';

import { asEpochMillis, type Instant, type Node } from '@prisms/core';
import { Ic, useBlockedTasks, useIsHydrated, useNodeTree, useRecentlyDeleted, type PrismsCommands, type StreamSubscriber } from '@prisms/ui';

import { dayLabel } from '../all-tasks';
import { findTasks, newestOpen, searchIndex, titleParts, type Matches, type SearchRow } from '../task-search';
import { tr } from '../terms';
import { CheckFace } from './CheckFace';
import { InboxCheck } from './CompleteInbox';
import { PentagonTone } from './ProjectDot';
import { useHistoryStream } from './useHistoryStream';
import { useScrollFade } from './useScrollFade';

/** What an empty search offers. */
const NEWEST_ROWS = 6;
/** Rows drawn at first, and added each time the list nears its end. */
const FIRST_ROWS = 14;
const MORE_ROWS = 40;
/** The panel's way out (theme.css `.px-tfind--out`). */
export const FIND_OUT_MS = 140;

/** The keys the bar's field hands over: each says whether it was used. */
export interface TaskFindKeys {
  move: (by: 1 | -1) => boolean;
  enter: () => boolean;
}

/** `value`, and for `ms` after it goes, the last one there was (`leaving`), so what it fed can fade out. */
export function useHeld<T>(value: T | null, ms: number): { value: T | null; leaving: boolean } {
  const [last, setLast] = useState(value);
  if (value !== null && value !== last) setLast(value);
  useEffect(() => {
    if (value !== null || last === null) return;
    const t = setTimeout(() => setLast(null), ms);
    return () => clearTimeout(t);
  }, [value, last, ms]);
  return { value: value ?? last, leaving: value === null && last !== null };
}

/** Deletions made on other devices arrive only while something holds the history stream open. */
function HoldHistory() {
  useHistoryStream(usePowerSync() as unknown as StreamSubscriber);
  return null;
}

interface TaskFindProps {
  /** What to look for. */
  text: string;
  /** On its way out: it keeps what it showed and takes no more keys or clicks. */
  leaving: boolean;
  id: string;
  keys: RefObject<TaskFindKeys | null>;
  /** The picked row's element id, as it changes. */
  onPicked: (picked: string | undefined) => void;
  commands: PrismsCommands;
  onOpen: (taskId: string) => void;
  onCheck: (taskId: string) => void;
  onReopen: (taskId: string) => void;
  onCompleteCapture: (capture: Node) => void;
  onCaptureInstead: () => void;
}

export function TaskFind({ text, leaving, id, keys, onPicked, commands, onOpen, onCheck, onReopen, onCompleteCapture, onCaptureInstead }: TaskFindProps) {
  const [now] = useState<Instant>(() => asEpochMillis(Date.now()));
  const tree = useNodeTree();
  const hydrated = useIsHydrated();
  const deleted = useRecentlyDeleted(now);
  const blocked = useBlockedTasks(now);
  const blockedIds = useMemo(() => new Set(blocked.map((b) => b.task.id)), [blocked]);
  const index = useMemo(() => searchIndex(tree, deleted), [tree, deleted]);
  const asked = text.trim();
  const { rows, words } = useMemo<Matches>(
    () => (asked === '' ? { rows: newestOpen(index, NEWEST_ROWS), words: [] } : findTasks(index, asked)),
    [index, asked],
  );

  // The picked row and how many are drawn start over with every new question.
  const [place, setPlace] = useState<{ asked: string; at: number | null; drawn: number }>({ asked, at: null, drawn: FIRST_ROWS });
  const here = place.asked === asked ? place : { asked, at: null, drawn: FIRST_ROWS };
  const total = rows.length;
  const at = Math.min(here.at ?? (asked !== '' ? 0 : -1), total - 1);
  const drawn = Math.min(total, Math.max(here.drawn, at + 1));

  const none = asked !== '' && total === 0;
  const picked = at >= 0 && !leaving ? `${id}-${at}` : undefined;
  useEffect(() => onPicked(picked), [onPicked, picked]);
  useEffect(() => () => onPicked(undefined), [onPicked]);

  const [failed, setFailed] = useState<string | null>(null);
  async function restore(taskId: string) {
    setFailed(null);
    try {
      await commands.restore(taskId);
    } catch (e) {
      setFailed(e instanceof Error ? e.message : String(e));
    }
  }
  const act = (row: SearchRow) => (row.state === 'deleted' ? void restore(row.task.id) : onOpen(row.task.id));

  useImperativeHandle(keys, () => ({
    move: (by) => {
      if (leaving || total === 0) return false;
      const from = at < 0 && by < 0 ? 0 : at; // nothing picked yet: ↑ starts from the end
      const next = (from + by + total) % total;
      setPlace({ asked, at: next, drawn: Math.max(drawn, Math.min(total, next + MORE_ROWS / 4)) });
      return true;
    },
    enter: () => {
      const row = leaving ? undefined : rows[at];
      if (!row) return false;
      act(row);
      return true;
    },
  }));

  // The panel's height follows what is in it, and eases between two answers.
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    const fit = () => {
      if (el.offsetHeight > 0 && box.current) box.current.style.height = `${el.offsetHeight + 2}px`;
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const nowMs = Date.now();
  // a press in here never takes the caret out of the bar
  const hold = (e: MouseEvent) => e.preventDefault();

  const check = (r: SearchRow) => {
    const taskId = r.task.id;
    if (r.state === 'deleted') return <span className="px-deleted-ic"><Ic name="trash" /></span>;
    if (r.state === 'done') return <button type="button" className="px-ckb px-ckb--done" data-testid={`task-find-reopen-${taskId}`} aria-label="Reopen" title="Reopen" onClick={() => onReopen(taskId)}><CheckFace /></button>;
    if (r.task.node_type === 'activity') return <InboxCheck activity={r.task} testId={`task-find-check-${taskId}`} onComplete={() => onCompleteCapture(r.task)} />;
    const isBlocked = blockedIds.has(taskId);
    return <button type="button" className="px-ckb" data-testid={`task-find-check-${taskId}`} aria-label="check off" disabled={isBlocked} title={isBlocked ? 'Blocked — finish what it waits on first' : undefined} onClick={() => onCheck(taskId)}><CheckFace /></button>;
  };

  return (
    <div ref={box} id={id} className={`px-tfind${leaving ? ' px-tfind--out' : ''}`} data-testid="task-find" onMouseDown={hold}>
      <HoldHistory />
      <div ref={inner} className="px-tfind-in">
        {failed && <p className="px-error" role="alert">{failed}</p>}
        {none ? (
          <div className="px-tfind-none" data-testid="task-find-none">
            <p>{hydrated ? <>{tr('No task has')} “{asked}” in its title.</> : 'Loading…'}</p>
            {hydrated && <button type="button" className="px-chip px-chip--btn" data-testid="task-find-capture" onClick={onCaptureInstead}><Ic name="plus" /> Capture it instead</button>}
          </div>
        ) : (
          <>
            <div className="px-tfind-h">
              {asked === '' ? 'Newest' : <>Found <span>{total}</span></>}
            </div>
            <FindList id={id} asked={asked} label={tr('Tasks found')} picked={at} count={drawn} onNearEnd={() => drawn < total && setPlace({ asked, at: here.at, drawn: drawn + MORE_ROWS })}>
              {rows.slice(0, drawn).map((r, i) => (
                <li
                  key={r.task.id}
                  id={`${id}-${i}`}
                  role="option"
                  aria-selected={i === at}
                  data-i={i}
                  data-testid={`task-find-${r.task.id}`}
                  data-state={r.state}
                  className={`px-tfind-row${i === at ? ' px-tfind-row--on' : ''}${r.state === 'open' ? '' : ' px-tfind-row--closed'}`}
                  onClick={(e) => {
                    if (r.state === 'deleted' || (e.target as Element).closest('button')) return;
                    onOpen(r.task.id);
                  }}
                >
                  {check(r)}
                  <span className="px-tfind-t">
                    {titleParts(r, words).map((p, k) => (p.hit ? <mark key={k}>{p.text}</mark> : p.text))}
                  </span>
                  <span className="px-proj">
                    {r.projectTitle ? <><PentagonTone projectId={r.projectId} /><span>{r.projectTitle}</span></> : <span>Unassigned</span>}
                  </span>
                  {r.state !== 'open' && <span className="px-tfind-when">{closedWhen(r, nowMs)}</span>}
                  {r.state === 'deleted' && <button type="button" className="px-btn px-btn--sm" data-testid={`task-find-restore-${r.task.id}`} onClick={() => void restore(r.task.id)}>Restore</button>}
                </li>
              ))}
            </FindList>
          </>
        )}
      </div>
    </div>
  );
}

/** "Done today", "Deleted Sat, 19 Dec". */
function closedWhen(r: SearchRow, nowMs: number): string {
  const verb = r.state === 'done' ? 'Done' : 'Deleted';
  const at = r.state === 'done' ? r.task.completed_at : r.task.deleted_at;
  if (at === null) return verb;
  const day = dayLabel(at, nowMs);
  return `${verb} ${day === 'Today' || day === 'Yesterday' ? day.toLowerCase() : day}`;
}

/** The rows, scrolling with no bar (the end with more behind it fades), the picked one kept in view. */
function FindList({ id, asked, label, picked, count, onNearEnd, children }: { id: string; asked: string; label: string; picked: number; count: number; onNearEnd: () => void; children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const list = useScrollFade<HTMLUListElement>(28, host);
  // new words, a new list: from its top, wherever the last one was scrolled to
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [asked, list]);
  useLayoutEffect(() => {
    if (picked < 0) return;
    list.current?.querySelector<HTMLElement>(`[data-i="${picked}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [picked, count, list]);
  return (
    <div ref={host} className="px-td-fade px-tfind-fade">
      <ul
        ref={list}
        id={`${id}-list`}
        role="listbox"
        aria-label={label}
        className="px-td-fade-in px-tfind-list"
        data-testid="task-find-list"
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.scrollTop + el.clientHeight * 2 > el.scrollHeight) onNearEnd();
        }}
      >
        {children}
      </ul>
    </div>
  );
}
