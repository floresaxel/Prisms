/**
 * What waits for an answer on My Day, one question at a time: a time the scheduler
 * suggests, and a session that ran suspiciously long. The count at the end leaves the
 * question for the next one. Answered, it is gone; with nothing to ask, so is the whole
 * strip. (What is late is answered on its row under Could be added, and a task whose time
 * went by, among the stops.)
 *
 * Testids: day-ask, day-ask-<answer> (keep, skip, yes, fix), day-ask-next.
 */
import { useState } from 'react';

import { Ic } from '@prisms/ui';

import type { ClockFormat } from '../clock-format';
import { clockText, type DayClock, type DaySpan } from '../myday-page';

export type Question =
  | { kind: 'suggested'; key: string; title: string; span: DaySpan }
  /** `why`: how long the session ran, and when. */
  | { kind: 'session'; key: string; title: string; why: string; itemId: string };

/** The questions there are: about the day ahead first, then about what was logged. */
export function questionsOf({ suggested, sessions }: { suggested: readonly { title: string; span: DaySpan }[]; sessions: readonly { itemId: string; title: string; why: string }[] }): Question[] {
  return [
    ...suggested.map<Question>((s) => ({ kind: 'suggested', key: `suggested:${s.span.id}`, title: s.title, span: s.span })),
    ...sessions.map<Question>((s) => ({ kind: 'session', key: `session:${s.itemId}`, title: s.title, why: s.why, itemId: s.itemId })),
  ];
}

export function DayAsk({ questions, clock, format, onKeep, onSkip, onYes, onFix }: {
  questions: readonly Question[];
  clock: DayClock;
  format: ClockFormat;
  onKeep: (blockId: string) => void;
  onSkip: (blockId: string) => void;
  onYes: (itemId: string) => void;
  onFix: () => void;
}) {
  const [at, setAt] = useState(0);
  if (questions.length === 0) return null;
  const i = at % questions.length;
  const q = questions[i]!;
  const answer = (id: string, label: string, onClick: () => void) => (
    <button type="button" className="px-dy-tb" data-testid={`day-ask-${id}`} onClick={onClick}>{label}</button>
  );
  return (
    <section className="px-dy-ask" aria-label="To decide" data-testid="day-ask" data-kind={q.kind}>
      <p key={q.key} className="px-dy-rise">
        <b>{q.title}</b> <small>{q.kind === 'suggested' ? `suggested for ${clockText(clock, q.span.from, format)}` : `${q.why}. Is that right?`}</small>
      </p>
      <div className="px-dy-answers">
        {q.kind === 'suggested' ? (
          <>{answer('keep', 'Keep', () => onKeep(q.span.id))}{answer('skip', 'Skip', () => onSkip(q.span.id))}</>
        ) : (
          <>{answer('yes', 'Yes', () => onYes(q.itemId))}{answer('fix', 'Change it', onFix)}</>
        )}
      </div>
      {questions.length > 1 && (
        <button type="button" className="px-dy-tb px-dy-nextq" data-testid="day-ask-next" title="Leave it, see the next one" onClick={() => setAt(i + 1)}>
          {i + 1} of {questions.length}
          <Ic name="chevr" />
        </button>
      )}
    </section>
  );
}
