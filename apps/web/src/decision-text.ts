/**
 * The words of Projects › Decisions: what each criterion Prisms scores by itself means
 * and why a project got what it got, how an end date reads, and what the "Worth a look"
 * figures say (core aggregates/decision-plan.ts works them out). No React in here.
 */
import { daysBetween, type CriterionSource, type DecisionLook, type IsoDate, type ProjectFacts, type ScheduledProject } from '@prisms/core';

import { formatShortDate } from './projects-model';
import { plural, tr } from './terms';

/** "A", "A and B", "A, B and C". */
export const andList = (l: readonly string[], word = 'and'): string => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} ${word} ${l.at(-1)}`);

/** "3 days", "1 day". */
export const days = (n: number): string => `${n} ${n === 1 ? 'day' : 'days'}`;

/** Hours to read: "22h", "45m", "1.5h" under ten. */
export function hoursText(minutes: number): string {
  if (minutes > 0 && minutes < 60) return `${Math.round(minutes)}m`;
  const h = minutes / 60;
  return `${h < 10 ? Math.round(h * 2) / 2 : Math.round(h)}h`;
}

/** 1 → "First", 4 → "4th". */
export const nth = (n: number): string => (n === 1 ? 'First' : `${n}${n % 100 > 3 && n % 100 < 21 ? 'th' : (['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')}`);

export const SOURCE_NAME: Record<CriterionSource, string> = {
  deadline: 'Deadline',
  unblocks: 'Unblocks',
  quick: 'Quick',
  nearly_done: 'Nearly done',
  gone_quiet: 'Gone quiet',
};

/** What the column is read from, in a line. */
export const sourceAbout = (s: CriterionSource): string =>
  ({
    deadline: 'From the due date and the hours left. 10 means no days to spare.',
    unblocks: tr('From the links between projects: how many wait on this one.'),
    quick: 'From the hours left: the fewer, the higher.',
    nearly_done: 'From how much of it is finished.',
    gone_quiet: 'From the days since you last worked on it.',
  })[s];

const left = (f: ProjectFacts): string => (f.leftMinutes === null ? 'no hours set' : `${hoursText(f.leftMinutes)} to go`);

export const lastWorked = (f: Pick<ProjectFacts, 'lastWorkedOn'>, today: IsoDate): string => {
  if (f.lastWorkedOn === null) return 'Not started';
  const n = daysBetween(f.lastWorkedOn, today);
  return n <= 0 ? 'Worked on today' : n === 1 ? 'Worked on yesterday' : `Last worked on ${days(n)} ago`;
};

/** Why a project has the score Prisms gave it. */
export function sourceWhy(s: CriterionSource, f: ProjectFacts, today: IsoDate, titleOf: (id: string) => string): string {
  switch (s) {
    case 'deadline':
      return f.due === null ? 'No due date' : `Due ${formatShortDate(f.due)}, ${left(f)}`;
    case 'unblocks':
      return f.unblocks.length ? `${andList(f.unblocks.map(titleOf))} ${f.unblocks.length > 1 ? 'wait' : 'waits'} on it` : 'Nothing waits on it';
    case 'quick':
      return f.leftMinutes === null ? 'Nobody has said how long it takes' : left(f);
    case 'nearly_done':
      return `${Math.round(f.percent)}% done`;
    case 'gone_quiet':
      return lastWorked(f, today);
  }
}

/** "12 Jan, in time", "3 Feb, 5 days late", "30 Mar" (no due date), or that nobody can say. */
export function endText(x: ScheduledProject, due: IsoDate | null): string {
  if (x.endsOn === null) return 'no date yet: it has no hours';
  return `${formatShortDate(x.endsOn)}${x.late > 0 ? `, ${days(x.late)} late` : due !== null ? ', in time' : ''}`;
}

export interface LookText {
  title: string;
  detail: string;
}

/** What a figure says, and what its way out does. */
export function lookText(l: DecisionLook, titleOf: (id: string) => string, dueOf: (id: string) => IsoDate | null): LookText {
  switch (l.kind) {
    case 'dates':
      return {
        title: `${plural(l.late, 'project')} would miss ${l.late === 1 ? 'its' : 'their'} date`,
        detail: l.more ? `In order of date, every date holds at ${l.hours} hours a week.` : 'In order of date, every date holds with the hours you have.',
      };
    case 'late': {
      const also = l.alsoLate.map(titleOf);
      return {
        title: `${titleOf(l.id)} would end ${days(l.days)} late`,
        detail: `On top it ends ${formatShortDate(l.endsOn)}, in time${also.length ? `, but then ${andList(also)} ${also.length > 1 ? 'are' : 'is'} late` : ''}.`,
      };
    }
    case 'overdue':
      return { title: `${titleOf(l.id)} is ${days(l.days)} past its date`, detail: `It was due ${formatShortDate(dueOf(l.id))}. Give it a new date, or put it first.` };
    case 'blank':
      return {
        title: `${named(l.ids, titleOf)} ${l.ids.length > 1 ? 'have' : 'has'} a score missing`,
        detail: 'Until then only the other columns rank them.',
      };
    case 'hours':
      return {
        title: `${named(l.ids, titleOf)} ${l.ids.length > 1 ? 'have' : 'has'} no hours`,
        detail: tr('Estimate its tasks or give it a budget, and its end date shows here.'),
      };
    case 'quiet': {
      const due = dueOf(l.id);
      return {
        title: `${titleOf(l.id)}: still for ${days(l.days)}`,
        detail: `${due === null ? 'It has no date.' : `Due ${formatShortDate(due)}.`} ${tr('Setting it aside takes its tasks off your lists.')}`,
      };
    }
    case 'near':
      return {
        title: `${titleOf(l.a)} and ${titleOf(l.b)} are nearly level`,
        detail: l.gap < 0.05 ? 'The same score: the order is a coin toss until you choose.' : `Only ${l.gap.toFixed(1)} apart. A small change would swap them.`,
      };
  }
}

/** Two are named; more are counted. */
const named = (ids: readonly string[], titleOf: (id: string) => string): string => (ids.length <= 2 ? andList(ids.map(titleOf)) : plural(ids.length, 'project'));

/** How many projects changed place between the order in use and this one, counting only those in both. */
export function placesMoved(ids: readonly string[], used: readonly string[] | null): ReadonlyMap<string, number> {
  const out = new Map<string, number>();
  if (used === null) return out;
  const here = new Set(ids);
  const had = new Set(used);
  const was = new Map(used.filter((id) => here.has(id)).map((id, i) => [id, i]));
  ids.filter((id) => had.has(id)).forEach((id, i) => {
    const d = was.get(id)! - i;
    if (d !== 0) out.set(id, d);
  });
  return out;
}
