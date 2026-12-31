/**
 * What waits for an answer on My Day, one question at a time: a time the scheduler
 * suggests, a late task, a capture with no project, a session that ran suspiciously long.
 * The count at the end leaves the question for the next one. Answered, it is gone; with
 * nothing to ask, so is the whole strip.
 *
 * Testids: day-ask, day-ask-<answer> (keep, skip, today, tomorrow, due, yes, fix),
 * day-ask-project, day-ask-next.
 */
import { useRef, useState, type ReactNode } from 'react';

import { Ic } from '@prisms/ui';

import type { ClockFormat } from '../clock-format';
import { clockText, type DayClock, type DaySpan, type DayTask } from '../myday-page';
import type { ProjectPickGroup } from '../project-pick-groups';
import { tr } from '../terms';
import { ProjectPicker } from './ProjectPicker';
import { DayPop } from './TaskPlanPops';
import type { DayActions } from './useDayActions';
import type { NewProjectApi } from './useNewProject';

export type Question =
  | { kind: 'suggested'; key: string; title: string; span: DaySpan }
  | { kind: 'late'; key: string; title: string; t: DayTask }
  | { kind: 'project'; key: string; title: string; t: DayTask }
  /** `why`: how long the session ran, and when. */
  | { kind: 'session'; key: string; title: string; why: string; itemId: string };

/** The questions there are, the most pressing kind first. */
export function questionsOf({ all, today, suggested, sessions, titleOf }: {
  all: ReadonlyMap<string, DayTask>;
  today: readonly DayTask[];
  suggested: readonly { taskId: string; span: DaySpan }[];
  sessions: readonly { itemId: string; title: string; why: string }[];
  titleOf: (taskId: string) => string | null;
}): Question[] {
  return [
    ...suggested.flatMap<Question>((s) => {
      const title = titleOf(s.taskId);
      return title === null ? [] : [{ kind: 'suggested', key: `suggested:${s.span.id}`, title, span: s.span }];
    }),
    // one with an hour of its own today is already answered
    ...[...all.values()].filter((t) => t.late > 0 && t.span === null).sort((a, b) => b.late - a.late).map<Question>((t) => ({ kind: 'late', key: `late:${t.id}`, title: t.task.title, t })),
    ...today.filter((t) => t.capture).map<Question>((t) => ({ kind: 'project', key: `project:${t.id}`, title: t.task.title, t })),
    ...sessions.map<Question>((s) => ({ kind: 'session', key: `session:${s.itemId}`, title: s.title, why: s.why, itemId: s.itemId })),
  ];
}

export const lateText = (days: number): string => `${days} ${days === 1 ? 'day' : 'days'} late`;

export function DayAsk({ questions, clock, format, pickGroups, newProject, act, onKeep, onSkip, onYes, onFix }: {
  questions: readonly Question[];
  clock: DayClock;
  format: ClockFormat;
  pickGroups: readonly ProjectPickGroup[];
  newProject: NewProjectApi | undefined;
  act: DayActions;
  onKeep: (blockId: string) => void;
  onSkip: (blockId: string) => void;
  onYes: (itemId: string) => void;
  onFix: () => void;
}) {
  const [at, setAt] = useState(0);
  const due = useRef<HTMLButtonElement>(null);
  const [picking, setPicking] = useState<string | null>(null);
  if (questions.length === 0) return null;
  const i = at % questions.length;
  const q = questions[i]!;
  const answer = (id: string, label: string, onClick: () => void) => (
    <button type="button" className="px-dy-tb" data-testid={`day-ask-${id}`} onClick={onClick}>{label}</button>
  );

  let why: ReactNode;
  let answers: ReactNode;
  if (q.kind === 'suggested') {
    why = `suggested for ${clockText(clock, q.span.from, format)}`;
    answers = <>{answer('keep', 'Keep', () => onKeep(q.span.id))}{answer('skip', 'Skip', () => onSkip(q.span.id))}</>;
  } else if (q.kind === 'late') {
    why = <span className="px-dy-late">{lateText(q.t.late)}</span>;
    answers = (
      <>
        {answer('today', 'Today', () => act.today(q.t))}
        {answer('tomorrow', 'Tomorrow', () => act.tomorrow(q.t))}
        <button ref={due} type="button" className="px-dy-tb" data-testid="day-ask-due" aria-haspopup="dialog" aria-expanded={picking === q.key} onClick={() => setPicking(picking === q.key ? null : q.key)}>Pick a day</button>
        {picking === q.key && <DayPop anchor={due} value={q.t.task.due_date} todayDate={clock.date} onPick={(date) => act.plan(q.t, date)} onClose={() => setPicking(null)} />}
      </>
    );
  } else if (q.kind === 'project') {
    why = tr('no project yet');
    answers = (
      <>
        <ProjectPicker groups={pickGroups} value="" placeholder={tr('Pick a project')} onChange={(id) => id !== '' && act.assign(q.t.task, id)} testId="day-ask-project" newProject={newProject} />
        {answer('tomorrow', 'Tomorrow', () => act.tomorrow(q.t))}
      </>
    );
  } else {
    why = `${q.why}. Is that right?`;
    answers = <>{answer('yes', 'Yes', () => onYes(q.itemId))}{answer('fix', 'Change it', onFix)}</>;
  }

  return (
    <section className="px-dy-ask" aria-label="To decide" data-testid="day-ask" data-kind={q.kind}>
      <p key={q.key} className="px-dy-in">
        <b>{q.title}</b>
        <small>{why}</small>
      </p>
      <div className="px-dy-answers">{answers}</div>
      {questions.length > 1 && (
        <button type="button" className="px-dy-tb px-dy-nextq" data-testid="day-ask-next" title="Leave it, see the next one" onClick={() => setAt(i + 1)}>
          {i + 1} of {questions.length}
          <Ic name="chevr" />
        </button>
      )}
    </section>
  );
}
