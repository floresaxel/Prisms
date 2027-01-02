/**
 * Where a line of the Journal goes when it is made a task. Always the Personal vision:
 *  - from a day's note, its "To-do" project, due that day;
 *  - from a week's, month's or quarter's, the project of those dates ("Week 53",
 *    "January 2027", "Q1 2027"), due on their last day.
 * The project is made the first time. A month's comes with a roadmap milestone that holds
 * it and the projects of its weeks; a quarter's holds its months', and their weeks'.
 */
import {
  addDays,
  childrenOf,
  findImplicitDefaultRoadmap,
  isAsideProject,
  isPersonalVision,
  MAX_ROADMAP_MILESTONES,
  notePeriodStart,
  periodSpan,
  readRoadmapMilestones,
  withRoadmapMilestones,
  type JsonObject,
  type Node,
  type NotePeriod,
  type RoadmapMilestone,
  type TreeIndex,
} from '@prisms/core';
import type { PrismsCommands } from '@prisms/ui';
import { periodName, weekFirstDay } from '@prisms/ui/model/journal-periods';

import { ensureDirectRoadmap } from './components/useNewProject';
import { sortOrderAtEnd } from './tasks-page';
import type { WeekFormat } from './week-format';

/** The dates a note is about: a day, or the period stored under `start`. */
export interface NoteDates {
  scale: 'day' | NotePeriod;
  start: string;
}

/**
 * Projects (and the roadmap they go in) on their way into the tree, by what they are for:
 * two lines made tasks one right after the other share one project.
 */
export type Filing = Map<string, Promise<string>>;

const TODO_PROJECT_TITLE = 'To-do';
/** One the user made or renamed themselves counts, however they write it. */
const TODO = /^to[- ]?do$/i;
const TODO_KEY = 'todo';
const ROADMAP_KEY = 'roadmap';
/** Project attribute: the dates it is for, 'week:2026-12-28'. Its title can be changed, and "Week 1" comes every year. */
export const PROJECT_PERIOD_KEY = 'journal_period';

const keyOf = ({ scale, start }: NoteDates): string => `${scale}:${start}`;
const datesOf = (node: Node): { scale: NotePeriod; start: string } | null => {
  const m = /^(week|month|quarter):(\d{4}-\d{2}-\d{2})$/.exec(String(node.attributes[PROJECT_PERIOD_KEY] ?? ''));
  return m ? { scale: m[1] as NotePeriod, start: m[2]! } : null;
};

const personalVisionIn = (tree: TreeIndex): Node | undefined => [...tree.byId.values()].find((n) => isPersonalVision(n));
const personalProjects = (tree: TreeIndex): Node[] => {
  const personal = personalVisionIn(tree);
  if (!personal) return [];
  return childrenOf(tree, personal.id)
    .flatMap((roadmap) => childrenOf(tree, roadmap.id))
    .filter((n) => n.node_type === 'project' && !isAsideProject(n));
};

/** The project in the tree for `key`, if there is one. (Archived ones are not in the tree.) */
function projectIn(tree: TreeIndex, key: string): Node | undefined {
  if (key === TODO_KEY) return personalProjects(tree).find((n) => TODO.test(n.title.trim()));
  const isIt = (n: Node) => n.node_type === 'project' && n.attributes[PROJECT_PERIOD_KEY] === key;
  // moved to another vision, it is still the one
  return personalProjects(tree).find(isIt) ?? [...tree.byId.values()].find((n) => isIt(n) && !isAsideProject(n));
}

/** Forget what has arrived: from then on the tree says what there is. */
export function settleFiling(tree: TreeIndex, filing: Filing): void {
  if (filing.size === 0) return;
  const personal = personalVisionIn(tree);
  for (const key of [...filing.keys()]) {
    if (key === ROADMAP_KEY ? personal && findImplicitDefaultRoadmap(tree, personal.id) : projectIn(tree, key)) filing.delete(key);
  }
}

// --- the milestones ----------------------------------------------------------------

/** A project for a week, a month or a quarter. */
export interface PeriodProject {
  id: string;
  scale: NotePeriod;
  start: string;
}

const LENGTH = { week: 0, month: 1, quarter: 2 } as const;
/** Free flow: a quarter's glass reaches past its months', whose names would be under its own. */
const AROUND_MONTHS = { l: 16, t: 40, r: 16, b: 16 };
const MILESTONE = 'journal:';
const milestoneIdOf = (scale: NotePeriod, start: string): string => `${MILESTONE}${scale}:${start}`;

/** The month or quarter `part` counts in: a week over two of them, where most of its days are. */
function holderOf(part: Omit<PeriodProject, 'id'>, scale: 'month' | 'quarter', format: WeekFormat): string {
  const firstDay = weekFirstDay(format);
  return notePeriodStart(scale, part.scale === 'week' ? addDays(periodSpan('week', part.start, firstDay).from, 3) : part.start);
}

/**
 * The roadmap's attributes once `added` is one of its projects: in the milestones of the
 * month and the quarter it is in, where there are any, and with one of its own that
 * gathers what of `others` is in it, unless it is a week's.
 */
export function withPeriodProject(
  attributes: Readonly<Record<string, unknown>>,
  added: PeriodProject,
  others: readonly PeriodProject[],
  format: WeekFormat,
): JsonObject {
  const inside = (part: PeriodProject, scale: NotePeriod, start: string) =>
    scale !== 'week' && LENGTH[part.scale] < LENGTH[scale] && holderOf(part, scale, format) === start;
  const own = milestoneIdOf(added.scale, added.start);
  const holders = new Set((['month', 'quarter'] as const).filter((s) => LENGTH[added.scale] < LENGTH[s]).map((s) => milestoneIdOf(s, holderOf(added, s, format))));
  const join = (m: RoadmapMilestone, ids: readonly string[]): RoadmapMilestone => ({ ...m, projectIds: [...new Set([...m.projectIds, ...ids])] });

  let next = readRoadmapMilestones(attributes).map((m) => (holders.has(m.id) ? join(m, [added.id]) : m));
  if (added.scale !== 'week') {
    const members = [added.id, ...others.filter((o) => inside(o, added.scale, added.start)).map((o) => o.id)];
    if (next.some((m) => m.id === own)) next = next.map((m) => (m.id === own ? join(m, members) : m));
    // it groups, and holds nothing back: next week does not wait for this one
    else next.push({ id: own, name: periodName(added.scale, added.start, format), blocking: false, projectIds: members, afterIds: [], ...(added.scale === 'quarter' ? { grow: AROUND_MONTHS } : {}) });
  }
  // a roadmap holds so many: the oldest of these makes room (its projects stay)
  while (next.length > MAX_ROADMAP_MILESTONES) {
    const startOf = (m: RoadmapMilestone) => m.id.slice(-10);
    const oldest = next.filter((m) => m.id.startsWith(MILESTONE) && m.id !== own).sort((a, b) => (startOf(a) < startOf(b) ? -1 : 1))[0];
    if (!oldest) break;
    next = next.filter((m) => m !== oldest);
  }
  return withRoadmapMilestones(attributes, next);
}

// --- a task ------------------------------------------------------------------------

/**
 * Creates the task, and says where it is; null when this account's Personal vision is
 * not here (yet), and nothing was created.
 */
export async function addJournalTask(
  tree: TreeIndex,
  commands: PrismsCommands,
  filing: Filing,
  task: { id: string; title: string },
  of: NoteDates,
  format: WeekFormat,
): Promise<{ project: string; vision: string; due: string } | null> {
  const personal = personalVisionIn(tree);
  if (!personal) return null;
  /** One at a time per key, and another try after a failure. */
  const once = (key: string, make: () => Promise<string>): Promise<string> => {
    const going = filing.get(key);
    if (going) return going;
    const started = make().catch((e: unknown) => {
      filing.delete(key);
      throw e;
    });
    filing.set(key, started);
    return started;
  };
  // not in the vision's current roadmap: Personal's are temporary, and these projects are not
  const roadmap = () => once(ROADMAP_KEY, () => ensureDirectRoadmap(tree, commands, personal.id));

  const { scale, start } = of;
  const span = scale === 'day' ? { from: start, to: start } : periodSpan(scale, start, weekFirstDay(format));
  const key = scale === 'day' ? TODO_KEY : keyOf(of);
  const existing = projectIn(tree, key);
  const isNew = !existing && !filing.has(key);
  const title = existing?.title ?? (scale === 'day' ? TODO_PROJECT_TITLE : periodName(scale, start, format));
  const parentId =
    existing?.id ??
    (await once(key, async () => {
      const roadmapId = await roadmap();
      return commands.createProject({
        roadmapId,
        title,
        sortOrder: sortOrderAtEnd(tree, roadmapId),
        ...(scale === 'day' ? {} : { startDate: span.from, dueDate: span.to, attributes: { [PROJECT_PERIOD_KEY]: key } }),
      });
    }));
  await commands.createTask({ id: task.id, parentId, title: task.title, sortOrder: sortOrderAtEnd(tree, parentId), dueDate: span.to });

  if (isNew && scale !== 'day') {
    const roadmapId = await roadmap();
    const others = childrenOf(tree, roadmapId).flatMap((n): PeriodProject[] => {
      const dates = n.node_type === 'project' ? datesOf(n) : null;
      return dates ? [{ id: n.id, ...dates }] : [];
    });
    await commands.patchNodeAttributes(roadmapId, (now) => withPeriodProject(now, { id: parentId, scale, start }, others, format));
  }
  return { project: title, vision: personal.title, due: span.to };
}
