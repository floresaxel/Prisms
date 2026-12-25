/**
 * Where the hours went: every day's clocked time, split over the visions it was
 * for. Pure, so the week on the Plan tab and the Analytics page count alike.
 *
 * A project's hours belong to the vision above it, a habit's to the vision it
 * serves. What is left over belongs to none (`null`): it is shown, never hidden.
 */
import { addDays, ancestorsOf, type Node, type TreeIndex } from '@prisms/core';

export interface ClockedDay {
  date: string;
  totalMinutes: number;
  projects: readonly { projectId: string | null; minutes: number }[];
}

/** A habit's own practice. One that counts a project's hours is left out: those are in the project already. */
export interface HabitHours {
  id: string;
  title: string;
  visionId: string;
  days: readonly { date: string; minutes: number }[];
}

export interface HoursRow {
  kind: 'project' | 'habit' | 'other';
  /** The project or habit; null for time that has neither. */
  id: string | null;
  title: string;
  minutes: number;
}

export interface DayHours {
  date: string;
  total: number;
  byVision: ReadonlyMap<string | null, number>;
}

export interface Hours {
  total: number;
  /** One for every day of the range, oldest first, also the empty ones. */
  days: readonly DayHours[];
  byVision: ReadonlyMap<string | null, { minutes: number; rows: readonly HoursRow[] }>;
}

export const visionOfNode = (tree: TreeIndex, id: string): Node | null => {
  const self = tree.byId.get(id);
  if (self?.node_type === 'vision') return self;
  return ancestorsOf(tree, id).find((a) => a.node_type === 'vision') ?? null;
};

export function splitHours({ logged, habits, tree, from, to }: { logged: readonly ClockedDay[]; habits: readonly HabitHours[]; tree: TreeIndex; from: string; to: string }): Hours {
  const clocked = new Map(logged.map((d) => [d.date, d]));
  const practised = new Map<string, { habit: HabitHours; minutes: number }[]>();
  for (const habit of habits) {
    for (const d of habit.days) {
      if (d.minutes <= 0 || d.date < from || d.date > to) continue;
      const list = practised.get(d.date);
      if (list) list.push({ habit, minutes: d.minutes });
      else practised.set(d.date, [{ habit, minutes: d.minutes }]);
    }
  }

  const rows = new Map<string | null, Map<string, HoursRow>>();
  const days: DayHours[] = [];
  let total = 0;
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const day = clocked.get(date);
    const byVision = new Map<string | null, number>();
    const add = (vision: string | null, row: Omit<HoursRow, 'minutes'>, minutes: number) => {
      if (minutes <= 0) return;
      byVision.set(vision, (byVision.get(vision) ?? 0) + minutes);
      const of = rows.get(vision) ?? rows.set(vision, new Map()).get(vision)!;
      const key = `${row.kind}:${row.id ?? ''}`;
      const had = of.get(key);
      if (had) had.minutes += minutes;
      else of.set(key, { ...row, minutes });
    };
    if (day) {
      let left = day.totalMinutes;
      for (const p of day.projects) {
        if (p.projectId === null) continue;
        left -= p.minutes;
        const node = tree.byId.get(p.projectId);
        // an archived project still had its hours, only its place is gone
        add(node ? (visionOfNode(tree, node.id)?.id ?? null) : null, { kind: 'project', id: p.projectId, title: node?.title ?? 'Archived' }, p.minutes);
      }
      for (const { habit, minutes } of practised.get(date) ?? []) {
        const counted = Math.min(minutes, Math.max(0, left));
        left -= counted;
        add(habit.visionId, { kind: 'habit', id: habit.id, title: habit.title }, counted);
      }
      if (left >= 0.5) add(null, { kind: 'other', id: null, title: 'Without a project' }, left);
      total += day.totalMinutes;
    }
    days.push({ date, total: day?.totalMinutes ?? 0, byVision });
  }

  const out = new Map<string | null, { minutes: number; rows: readonly HoursRow[] }>();
  for (const [vision, of] of rows) {
    const list = [...of.values()].sort((a, b) => b.minutes - a.minutes);
    out.set(vision, { minutes: list.reduce((n, r) => n + r.minutes, 0), rows: list });
  }
  return { total, days, byVision: out };
}

export interface HoursBar {
  from: string;
  to: string;
  total: number;
  byVision: ReadonlyMap<string | null, number>;
}

/** The days of a range in groups of `size`: 1 for a bar a day, 7 for a bar a week. */
export function barsOf(days: readonly DayHours[], size: number): HoursBar[] {
  const out: HoursBar[] = [];
  for (let i = 0; i < days.length; i += size) {
    const part = days.slice(i, i + size);
    const byVision = new Map<string | null, number>();
    for (const d of part) for (const [v, m] of d.byVision) byVision.set(v, (byVision.get(v) ?? 0) + m);
    out.push({ from: part[0]!.date, to: part.at(-1)!.date, total: part.reduce((n, d) => n + d.total, 0), byVision });
  }
  return out;
}
