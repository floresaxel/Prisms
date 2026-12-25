/** Open tasks laid out by when they are due (pure; unit-tested). */
import { addDays, type Node } from '@prisms/core';
import { newestFirst } from '@prisms/ui/model/myday-lists';

export type DueKey = 'late' | 'today' | 'tomorrow' | 'week' | 'later' | 'none';

export const DUE_LABEL: Record<DueKey, string> = {
  late: 'Late',
  today: 'Today',
  tomorrow: 'Tomorrow',
  week: 'This week',
  later: 'Later',
  none: 'No date',
};

const ORDER: readonly DueKey[] = ['late', 'today', 'tomorrow', 'week', 'later', 'none'];

export function dueKeyOf(date: string | null, today: string): DueKey {
  if (date === null) return 'none';
  if (date < today) return 'late';
  if (date === today) return 'today';
  if (date === addDays(today, 1)) return 'tomorrow';
  return date <= addDays(today, 7) ? 'week' : 'later';
}

/** The groups that have something in them: soonest first, undated newest first, pinned on top of each. */
export function byDue(tasks: readonly Node[], today: string, isPinned: (t: Node) => boolean): { key: DueKey; tasks: Node[] }[] {
  const groups = new Map<DueKey, Node[]>();
  for (const t of tasks) {
    const key = dueKeyOf(t.due_date, today);
    const list = groups.get(key);
    if (list) list.push(t);
    else groups.set(key, [t]);
  }
  return ORDER.flatMap((key) => {
    const list = groups.get(key);
    if (!list) return [];
    list.sort((a, b) => Number(isPinned(b)) - Number(isPinned(a)) || ((a.due_date ?? '') < (b.due_date ?? '') ? -1 : (a.due_date ?? '') > (b.due_date ?? '') ? 1 : newestFirst(a, b)));
    return [{ key, tasks: list }];
  });
}
