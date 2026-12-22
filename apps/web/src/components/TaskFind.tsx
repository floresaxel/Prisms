/**
 * What drops out of Tasks' capture bar (screens/Tasks.tsx, TasksCaptureForm): the one
 * bar both captures and finds.
 *   • While a new title is typed, "Already on your list" shows the closest tasks, so a
 *     duplicate is seen before it is added. Nothing is picked until ↓ is pressed, so
 *     Enter still captures.
 *   • Searching ("/", or the magnifier in the bar), it lists every task whose title
 *     holds the words: open, done and recently deleted. The first one is picked, so
 *     Enter opens it. With nothing typed yet it offers the newest open tasks.
 * What matches is task-search.ts. A row opens the task's details card, and carries the
 * same check as every other list (or Restore, once deleted).
 *
 * Mounted only while the bar asks something, so an idle Tasks screen indexes nothing;
 * the rows are added a few at a time as the list is scrolled.
 *
 * Testids: task-find (the panel, `data-mode`), task-find-list, task-find-<id>,
 * task-find-check-<id>, task-find-reopen-<id>, task-find-restore-<id>, task-find-all,
 * task-find-none, task-find-capture.
 */
import { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react';

import { usePowerSync } from '@powersync/react';

import { asEpochMillis, type Instant, type Node } from '@prisms/core';
import { Ic, useBlockedTasks, useIsHydrated, useNodeTree, useRecentlyDeleted, type PrismsCommands, type StreamSubscriber } from '@prisms/ui';

import { dayLabel } from '../all-tasks';
import { findTasks, newestOpen, searchIndex, similarTasks, titleParts, type SearchRow } from '../task-search';
import { tr } from '../terms';
import { CheckFace } from './CheckFace';
import { InboxCheck } from './CompleteInbox';
import { PentagonTone } from './ProjectDot';
import { useHistoryStream } from './useHistoryStream';
import { useScrollFade } from './useScrollFade';

/** How many tasks "Already on your list" shows; "See all" searches for the rest. */
const SIMILAR_ROWS = 4;
/** What an empty search offers. */
const NEWEST_ROWS = 6;
/** Rows drawn at first, and added each time the list nears its end. */
const FIRST_ROWS = 14;
const MORE_ROWS = 40;
/** The panel's way out (theme.css `.px-tfind--out`). */
export const FIND_OUT_MS = 140;

export interface TaskAsk {
  mode: 'find' | 'similar';
  text: string;
}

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

interface Found {
  rows: SearchRow[];
  words: string[];
}

interface TaskFindProps {
  ask: TaskAsk;
  /** On its way out: it keeps what it showed and takes no more keys or clicks. */
  leaving: boolean;
  id: string;
  keys: RefObject<TaskFindKeys | null>;
  /** Whether anything is showing, and the picked row's element id. */
  onShow: (open: boolean, picked: string | undefined) => void;
  commands: PrismsCommands;
  onOpen: (taskId: string) => void;
  onCheck: (taskId: string) => void;
  onReopen: (taskId: string) => void;
  onCompleteCapture: (capture: Node) => void;
  onSeeAll: () => void;
  onCaptureInstead: () => void;
}

export function TaskFind({ ask, leaving, id, keys, onShow, commands, onOpen, onCheck, onReopen, onCompleteCapture, onSeeAll, onCaptureInstead }: TaskFindProps) {
  const find = ask.mode === 'find';
  const [now] = useState<Instant>(() => asEpochMillis(Date.now()));
  const tree = useNodeTree();
  const hydrated = useIsHydrated();
  const deleted = useRecentlyDeleted(now);
  const blocked = useBlockedTasks(now);
  const blockedIds = useMemo(() => new Set(blocked.map((b) => b.task.id)), [blocked]);
  const index = useMemo(() => searchIndex(tree, deleted), [tree, deleted]);
  const asked = ask.text.trim();
  const live = useMemo<Found>(() => {
    if (!find) return similarTasks(index, asked);
    return asked === '' ? { rows: newestOpen(index, NEWEST_ROWS), words: [] } : findTasks(index, asked);
  }, [index, find, asked]);
  // Leaving, it stays as it was: the task just captured must not flash up as "already on your list".
  const [kept, setKept] = useState(live);
  if (!leaving && kept !== live) setKept(live);
  const { rows, words } = leaving ? kept : live;

  // The picked row and how many are drawn start over with every new question.
  const question = `${ask.mode}:${asked}`;
  const [place, setPlace] = useState<{ question: string; at: number | null; drawn: number }>({ question, at: null, drawn: FIRST_ROWS });
  const here = place.question === question ? place : { question, at: null, drawn: FIRST_ROWS };
  const total = rows.length;
  const reach = find ? total : Math.min(total, SIMILAR_ROWS);
  const at = Math.min(here.at ?? (find && asked !== '' ? 0 : -1), reach - 1);
  const drawn = Math.min(reach, Math.max(here.drawn, at + 1));

  const none = find && asked !== '' && total === 0;
  const open = find || total > 0;
  const picked = open && at >= 0 ? `${id}-${at}` : undefined;
  useEffect(() => onShow(open && !leaving, leaving ? undefined : picked), [onShow, open, leaving, picked]);
  useEffect(() => () => onShow(false, undefined), [onShow]);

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
      if (leaving || reach === 0) return false;
      // while capturing, one step above the first row is "nothing picked": Enter captures again
      const low = find ? 0 : -1;
      const span = reach - low;
      const from = at < low ? (by > 0 ? low - 1 : low) : at;
      const next = low + ((((from - low + by) % span) + span) % span);
      setPlace({ question, at: next, drawn: Math.max(drawn, Math.min(reach, next + MORE_ROWS / 4)) });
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
    if (!open || !el) return;
    const fit = () => {
      if (el.offsetHeight > 0 && box.current) box.current.style.height = `${el.offsetHeight + 2}px`;
    };
    fit();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [open]);

  if (!open) return null;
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
    <div ref={box} id={id} className={`px-tfind${leaving ? ' px-tfind--out' : ''}`} data-testid="task-find" data-mode={ask.mode} onMouseDown={hold}>
      {find && <HoldHistory />}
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
              {!find ? <>Already on your list <span>{total}</span></> : asked === '' ? 'Newest' : <>Found <span>{total}</span></>}
            </div>
            <FindList key={ask.mode} id={id} question={question} label={find ? tr('Tasks found') : tr('Tasks already on your list')} picked={at} count={drawn} onNearEnd={() => drawn < reach && setPlace({ question, at: here.at, drawn: drawn + MORE_ROWS })}>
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
                    {titleParts(r, words, !find).map((p, k) => (p.hit ? <mark key={k}>{p.text}</mark> : p.text))}
                  </span>
                  <span className="px-proj">
                    {r.projectTitle ? <><PentagonTone projectId={r.projectId} /><span>{r.projectTitle}</span></> : <span>Unassigned</span>}
                  </span>
                  {r.state !== 'open' && <span className="px-tfind-when">{closedWhen(r, nowMs)}</span>}
                  {r.state === 'deleted' && <button type="button" className="px-btn px-btn--sm" data-testid={`task-find-restore-${r.task.id}`} onClick={() => void restore(r.task.id)}>Restore</button>}
                </li>
              ))}
            </FindList>
            {!find && total > reach && (
              <div className="px-tfind-f">
                <button type="button" className="px-chip px-chip--btn" data-testid="task-find-all" onClick={onSeeAll}><Ic name="search" /> See all</button>
              </div>
            )}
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
function FindList({ id, question, label, picked, count, onNearEnd, children }: { id: string; question: string; label: string; picked: number; count: number; onNearEnd: () => void; children: ReactNode }) {
  const host = useRef<HTMLDivElement>(null);
  const list = useScrollFade<HTMLUListElement>(28, host);
  // new words, a new list: from its top, wherever the last one was scrolled to
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = 0;
  }, [question, list]);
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
