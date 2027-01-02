/** Tasks as My Day has them, for its rules' tests. */
import type { Node } from '@prisms/core';
import type { AgendaBlock } from '@prisms/ui';

import { isPinnedToday, isTodays, slotOf, spanNow, type DaySpan, type DayTask } from '../../src/myday-page';
import { shapeFixture } from './shape-fixture';

export const TODAY = '2026-12-21'; // a Monday
export const NY = 'America/New_York';

const { ids } = shapeFixture();
export const node = (id: string, extra: Partial<Node> = {}): Node => ({ ...ids.t2, id, title: id, due_date: null, estimate_minutes: null, habit_id: null, attributes: {}, ...extra });
export const span = (from: number, to: number, extra: Partial<DaySpan> = {}): DaySpan => ({ id: `s${from}`, from, to, anchored: false, block: { id: `s${from}` } as AgendaBlock, ...extra });

/** An open task as the page has it. `spans` make it today's, as the Agenda does. */
export function dayTask(id: string, { task = {}, spans = [], focus = null, now = 600, ...rest }: Partial<Omit<DayTask, 'task' | 'spans'>> & { task?: Partial<Node>; spans?: DaySpan[]; now?: number } = {}): DayTask {
  const n = node(id, task);
  return {
    id,
    task: n,
    item: null,
    capture: false,
    projectId: 'p',
    projectTitle: 'Project',
    blocked: false,
    blockedBy: '',
    logged: 0,
    left: n.estimate_minutes,
    spans,
    span: spanNow(spans, now),
    allDay: null,
    focus,
    slot: slotOf(spans, focus, now),
    today: isTodays(n, TODAY, spans.length > 0 || focus !== null),
    late: 0,
    pinned: isPinnedToday(n),
    ...rest,
  };
}
export const mapOf = (...tasks: DayTask[]): Map<string, DayTask> => new Map(tasks.map((t) => [t.id, t]));
export const names = (tasks: readonly { id: string }[]): string[] => tasks.map((t) => t.id);
