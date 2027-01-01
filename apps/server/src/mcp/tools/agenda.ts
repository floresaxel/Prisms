/** The Agenda: what is on it, where there is room, putting things on it, suggestions and saved plans. */
import {
  addDays,
  allDayDates,
  allDayLength,
  asEpochMillis,
  blockTaskIds,
  earliestFit,
  expandWindows,
  freeRegions,
  initialSortOrder,
  MAX_FOCUS_TASKS,
  sortOrderBetween,
  VISION_COLORS,
  weekStart,
  type Interval,
  type IsoDate,
  type Node,
  type PlanSlot,
  type ScheduleBlock,
} from '@prisms/core';
import { agenda_plans } from '@prisms/db';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { systemClock } from '../../jobs/clock';
import { runScheduleOptimize } from '../../jobs/schedule-optimize';
import { defineTool, type ToolContext } from '../tool';
import { calendarDay, DAY, daySchema, dayBounds, hours, ITEM, itemRef, parseDay, parseTime, TIME, timeSchema, ToolError, WEEKDAYS } from '../values';
import { isoRow, World } from '../world';
import type { Command } from '../writer';
import { dayRange } from './overview';

const MIN = 60_000;
/** What dragging a task with no estimate onto the Agenda gives it. */
const DEFAULT_MINUTES = 30;
const color = z.enum(VISION_COLORS as unknown as [string, ...string[]]);

const spanOf = (b: ScheduleBlock): Interval => ({ start: Date.parse(b.starts_at), end: Date.parse(b.ends_at) });

/** Everything on the Agenda that takes its time, and the days taken off whole, as intervals by start. */
function busy(w: World, from: number, to: number): Interval[] {
  return w
    .blocksBetween(from, to)
    .filter((b) => !b.all_day || (b.block_kind === 'timeblock' && b.blocks_others))
    .map(spanOf)
    .sort((a, b) => a.start - b.start);
}

const windowsIn = (w: World, from: number, to: number) => expandWindows(w.windows, w.tz, { from: asEpochMillis(from), to: asEpochMillis(to) });

/** Minutes a task still needs: its estimate less what is logged. */
function minutesFor(w: World, task: Node): number {
  const left = (task.estimate_minutes ?? 0) - (w.logged.get(task.id) ?? 0);
  return left > 0 ? Math.min(1440, Math.ceil(left)) : (task.estimate_minutes ?? DEFAULT_MINUTES);
}

/** What a block at [start, end) runs into: other blocks, or hours the user keeps free. */
function clashes(w: World, start: number, end: number, own: ReadonlySet<string>): string[] {
  const out = w
    .blocksBetween(start, end)
    .filter((b) => !b.all_day && !own.has(b.id))
    .map((b) => {
      const v = w.blockView(b);
      return `overlaps "${String(v['title'])}" (${String(v['starts']).slice(11, 16)} to ${String(v['ends']).slice(11, 16)})`;
    });
  if (!windowsIn(w, start, end).some((x) => x.start <= start && x.end >= end)) out.push('is partly or wholly in reserved hours');
  return out;
}

// --- reading -------------------------------------------------------------------------------

export const getAgenda = defineTool({
  name: 'get_agenda',
  title: 'The Agenda',
  description: 'What is on the Agenda, day by day: tasks, focus time (one stretch for several tasks, listed in focus_tasks), events, breaks and all-day items, plus any suggested times still to be accepted. Default: today and the next 6 days.',
  access: 'read',
  input: z.strictObject({ from: daySchema.optional().describe(DAY), to: daySchema.optional().describe(DAY) }),
  async run(a, c) {
    const { world: w } = c;
    const today = w.calendarToday;
    const range = dayRange(c, a.from, a.to, { from: today, to: addDays(today, 6) }, today);
    const byDay = new Map<IsoDate, { items: unknown[]; minutes: number }>();
    for (let d = range.from; d <= range.to; d = addDays(d, 1)) byDay.set(d, { items: [], minutes: 0 });
    const add = (d: IsoDate, b: ScheduleBlock): void => {
      const at = byDay.get(d);
      if (!at) return;
      at.items.push(w.blockView(b));
      if ((b.block_kind === 'task' || b.focus_tasks !== null) && !b.all_day) at.minutes += (Date.parse(b.ends_at) - Date.parse(b.starts_at)) / MIN;
    };
    for (const b of w.blocksBetween(range.start, range.end)) {
      if (b.all_day) for (const d of allDayDates(asEpochMillis(Date.parse(b.starts_at)), asEpochMillis(Date.parse(b.ends_at)), w.tz)) add(d, b);
      else add(calendarDay(Date.parse(b.starts_at), w.tz), b);
    }
    return {
      timezone: w.tz,
      days: [...byDay].map(([d, x]) => ({ day: d, weekday: WEEKDAYS[(new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7], planned_hours: hours(x.minutes) || null, items: x.items })),
      suggestions: w.blocksBetween(range.start, range.end, true).map((b) => w.blockView(b)),
    };
  },
});

export const findFreeTime = defineTool({
  name: 'find_free_time',
  title: 'Find free time',
  description: 'The free stretches on the Agenda long enough for something, outside reserved hours and around everything already there. Default: the next 7 days.',
  access: 'read',
  input: z.strictObject({
    minutes: z.number().int().min(5).max(1440).default(30),
    from: daySchema.optional().describe(DAY),
    to: daySchema.optional().describe(DAY),
    limit: z.number().int().min(1).max(100).default(30),
  }),
  async run(a, c) {
    const { world: w } = c;
    const today = w.calendarToday;
    const range = dayRange(c, a.from, a.to, { from: today, to: addDays(today, 6) }, today);
    const from = Math.max(range.start, w.now);
    const free = from < range.end ? freeRegions(windowsIn(w, from, range.end), busy(w, from, range.end), from, a.minutes * MIN) : [];
    return { free: free.slice(0, a.limit).map((f) => ({ day: calendarDay(f.start, w.tz), starts: w.time(f.start), ends: w.time(f.end), minutes: Math.floor((f.end - f.start) / MIN) })), more: free.length > a.limit ? free.length - a.limit : null };
  },
});

// --- putting things on it --------------------------------------------------------------------

const newBlock = z.strictObject({
  task: itemRef.optional().describe(`A task to work on then: ${ITEM}.`),
  focus_tasks: z.array(itemRef).max(MAX_FOCUS_TASKS).optional().describe(`Up to ${MAX_FOCUS_TASKS} tasks pooled into one Focus time session (instead of task).`),
  title: z.string().trim().min(1).max(500).optional().describe('Instead of a task: an event or a stretch of blocked time.'),
  kind: z.enum(['task', 'event', 'focus', 'break']).optional().describe('Worked out from task, focus_tasks or title; give "break" for a planned break.'),
  starts: timeSchema.optional().describe(`${TIME}. Leave out to use the first free time from now.`),
  ends: timeSchema.optional(),
  minutes: z.number().int().min(5).max(1440).optional().describe('Instead of ends. Default: what the task still needs, or 30.'),
  all_day: z.strictObject({ first: daySchema.describe(DAY), last: daySchema.optional().describe('Default: the same day.') }).optional().describe('Instead of starts and ends.'),
  note: z.string().max(10_000).optional(),
  color: color.optional().describe("For an event. A task wears its vision's color, or its own (update_tasks)."),
  locked: z.boolean().optional().describe('It never moves: not by hand, and not by suggestions.'),
  blocks_time: z.boolean().optional().describe('For an event: nothing else is to be scheduled over it.'),
});

const allDaySpan = (w: World, span: { first: string; last?: string | undefined }): { start: number; end: number } => {
  const first = parseDay(span.first, w.calendarToday);
  const last = span.last === undefined ? first : parseDay(span.last, w.calendarToday);
  if (last < first) throw new ToolError(`The last day (${last}) is before the first (${first}).`);
  return { start: dayBounds(first, w.tz).start, end: dayBounds(last, w.tz).end };
};

export const scheduleBlocks = defineTool({
  name: 'schedule_blocks',
  title: 'Put on the Agenda',
  description:
    'Put tasks, events, breaks or all-day items on the Agenda. Without a start, each goes in the first free time from now, outside reserved hours. Overlaps are allowed and reported, as in the app. Use get_agenda or find_free_time first to choose good times.',
  access: 'write',
  commands: ['block.create'],
  input: z.strictObject({ blocks: z.array(newBlock).min(1).max(50) }),
  async run({ blocks }, c) {
    const { world: w, write } = c;
    const horizon = w.now + 21 * 86_400_000;
    const taken = busy(w, w.now, horizon);
    const windows = windowsIn(w, w.now, horizon);
    const made: { id: string; start: number; end: number; allDay: boolean }[] = [];
    const commands = blocks.map((b, i): Command => {
      const which = blocks.length > 1 ? `Item ${i + 1}: ` : '';
      const kind = b.kind ?? (b.focus_tasks !== undefined ? 'focus' : b.task ? 'task' : 'event');
      if (kind === 'task' && (!b.task || b.title || b.focus_tasks !== undefined)) throw new ToolError(`${which}a task goes on the Agenda by \`task\` alone: it shows its own title.`);
      if (kind === 'focus' && b.task) throw new ToolError(`${which}a focus session pools tasks in \`focus_tasks\`, not \`task\`.`);
      if (kind === 'event' && (!b.title || b.task || b.focus_tasks !== undefined)) throw new ToolError(`${which}an event needs a title, and no task.`);
      if (kind === 'break' && (b.task || b.focus_tasks !== undefined)) throw new ToolError(`${which}a break has no task.`);
      if (kind !== 'event' && kind !== 'focus' && b.color) throw new ToolError(`${which}only an event or focus session has a color of its own here.`);
      const task = b.task ? w.item(b.task, ['task'], 'task (give a capture a project first, with assign_captures)') : null;
      if (task?.completed_at) throw new ToolError(`${which}${w.named(task)} is done. Reopen it first with complete_tasks.`);
      const focusIds = kind === 'focus' ? [...new Set((b.focus_tasks ?? []).map((ref) => w.item(ref, ['task', 'activity']).id))] : null;
      let start: number;
      let end: number;
      if (b.all_day) {
        if (b.starts || b.ends || b.minutes) throw new ToolError(`${which}give all_day, or a time, not both.`);
        ({ start, end } = allDaySpan(w, b.all_day));
      } else {
        const minutes = b.minutes ?? (task ? minutesFor(w, task) : DEFAULT_MINUTES);
        if (b.starts === undefined) {
          if (b.ends) throw new ToolError(`${which}give a start too.`);
          // on the quarter hour, where a hand would put it
          const from = Math.ceil(w.now / (15 * MIN)) * 15 * MIN;
          const at = earliestFit(windows, taken, from, minutes * MIN);
          if (at === null) throw new ToolError(`${which}there is no free stretch of ${minutes} minutes in the next three weeks.`);
          start = at;
          end = at + minutes * MIN;
        } else {
          start = parseTime(b.starts, w.tz);
          end = b.ends ? parseTime(b.ends, w.tz) : start + minutes * MIN;
          if (b.ends && b.minutes) throw new ToolError(`${which}give ends or minutes, not both.`);
        }
        if (end <= start) throw new ToolError(`${which}it has to end after it starts.`);
        taken.push({ start, end });
        taken.sort((x, y) => x.start - y.start);
      }
      const id = write.newId();
      made.push({ id, start, end, allDay: b.all_day !== undefined });
      return {
        name: 'block.create',
        payload: {
          id,
          task_id: task?.id ?? null,
          block_kind: kind === 'event' || kind === 'focus' ? 'timeblock' : kind,
          starts_at: new Date(start).toISOString(),
          ends_at: new Date(end).toISOString(),
          ...(kind === 'event' ? { title: b.title } : kind === 'focus' ? { title: b.title ?? 'Focus time', focus_tasks: focusIds ?? [] } : kind === 'break' ? { title: b.title ?? 'Break', planned_minutes: Math.min(240, Math.round((end - start) / MIN)) } : {}),
          ...(b.note ? { note: b.note } : {}),
          ...(b.color ? { color: b.color } : {}),
          ...(b.locked ? { anchor_type: 'both' } : {}),
          ...(b.blocks_time !== undefined ? { blocks_others: b.blocks_time } : {}),
          ...(b.all_day ? { all_day: true } : {}),
        },
      };
    });
    await write.run(...commands);
    const now = await c.fresh();
    return { scheduled: made.map((m) => ({ ...now.blockView(now.block(m.id)), note_well: m.allDay ? null : clashes(now, m.start, m.end, new Set([m.id])) })) };
  },
});

export const updateBlock = defineTool({
  name: 'update_block',
  title: 'Move or change a block',
  description: 'Move something on the Agenda, make it longer or shorter, or change its title, note, color or lock. A new start alone keeps its length. A locked block has to be unlocked (locked: false) to move, which can be in the same call.',
  access: 'write',
  idempotent: true,
  commands: ['block.move', 'block.update', 'block.set_anchor'],
  input: z.strictObject({
    block: z.uuid().describe('Its id, from get_agenda.'),
    starts: timeSchema.optional().describe(TIME),
    ends: timeSchema.optional(),
    minutes: z.number().int().min(5).max(1440).optional(),
    all_day: z.strictObject({ first: daySchema, last: daySchema.optional() }).optional().describe('Make it (or move it as) an all-day item.'),
    task: itemRef.optional().describe('Make it about this task instead.'),
    focus_tasks: z.array(itemRef).max(MAX_FOCUS_TASKS).nullable().optional().describe(`Focus time pool: up to ${MAX_FOCUS_TASKS} tasks, or null to turn it back into an ordinary event.`),
    title: z.string().trim().min(1).max(500).optional().describe('For an event, focus session or break.'),
    note: z.string().max(10_000).optional(),
    color: color.nullable().optional().describe('For an event.'),
    locked: z.boolean().optional(),
    blocks_time: z.boolean().optional(),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const b = w.block(a.block);
    if (b.status === 'suggested') throw new ToolError('This is a suggestion: accept or reject it with answer_suggestions.');
    const commands: Command[] = [];
    if (a.locked === false && b.anchor_type !== 'none') commands.push({ name: 'block.set_anchor', payload: { id: b.id, anchor_type: 'none' } });
    const span = spanOf(b);
    if (a.all_day) {
      if (a.starts || a.ends || a.minutes) throw new ToolError('Give all_day, or a time, not both.');
      const to = allDaySpan(w, a.all_day);
      commands.push({ name: 'block.move', payload: { id: b.id, starts_at: new Date(to.start).toISOString(), ends_at: new Date(to.end).toISOString(), all_day: true } });
    } else if (a.starts || a.ends || a.minutes) {
      if (a.ends && a.minutes) throw new ToolError('Give ends or minutes, not both.');
      if (b.all_day && !a.starts) throw new ToolError('It is an all-day item: give a start time to put it at a time of day.');
      const start = a.starts ? parseTime(a.starts, w.tz) : span.start;
      const length = a.minutes ? a.minutes * MIN : b.all_day ? DEFAULT_MINUTES * MIN : span.end - span.start;
      const end = a.ends ? parseTime(a.ends, w.tz) : start + length;
      if (end <= start) throw new ToolError('It has to end after it starts.');
      commands.push({ name: 'block.move', payload: { id: b.id, starts_at: new Date(start).toISOString(), ends_at: new Date(end).toISOString(), ...(b.all_day ? { all_day: false } : {}) } });
    }
    const task = a.task === undefined ? null : w.item(a.task, ['task']);
    if (a.focus_tasks !== undefined && a.focus_tasks !== null && (task || b.block_kind !== 'timeblock')) throw new ToolError('Only a timeblock or focus session holds focus_tasks.');
    const focusTasks = a.focus_tasks === undefined ? undefined : a.focus_tasks === null ? null : [...new Set(a.focus_tasks.map((ref) => w.item(ref, ['task', 'activity']).id))];
    if (a.color !== undefined && (task || b.block_kind !== 'timeblock')) throw new ToolError("Only an event has a color of its own here. For a task's use update_tasks.");
    if (a.title !== undefined && (task || b.block_kind === 'task')) throw new ToolError('A task shows its own title. Rename it with update_tasks.');
    const patch = {
      ...(task && task.id !== b.task_id ? { task_id: task.id, block_kind: 'task' } : {}),
      ...(focusTasks !== undefined ? { focus_tasks: focusTasks } : {}),
      ...(a.title !== undefined ? { title: a.title } : {}),
      ...(a.note !== undefined ? { note: a.note } : {}),
      ...(a.color !== undefined ? { color: a.color } : {}),
      ...(a.blocks_time !== undefined ? { blocks_others: a.blocks_time } : {}),
    };
    if (Object.keys(patch).length > 0) commands.push({ name: 'block.update', payload: { id: b.id, ...patch } });
    if (a.locked === true && b.anchor_type === 'none') commands.push({ name: 'block.set_anchor', payload: { id: b.id, anchor_type: 'both' } });
    if (commands.length === 0) throw new ToolError('Nothing to change.');
    await write.run(...commands);
    const now = await c.fresh();
    const after = now.block(b.id);
    const at = spanOf(after);
    return { ...now.blockView(after), note_well: after.all_day ? null : clashes(now, at.start, at.end, new Set([b.id])) };
  },
});

// --- suggestions -----------------------------------------------------------------------------

export const suggestSchedule = defineTool({
  name: 'suggest_schedule',
  title: 'Suggest times for open tasks',
  description:
    "Have Prisms' own scheduler find times over the next days for the tasks that have an estimate: by due date and what waits on what, outside reserved hours and around what is locked. The times appear on the Agenda as suggestions, replacing the last ones; nothing is scheduled until it is accepted (answer_suggestions).",
  access: 'write',
  input: z.strictObject({}),
  async run(_a, c) {
    const limited = c.suggestGate?.();
    if (limited && !limited.allowed) throw new ToolError(`Too many schedule suggestions asked for at once; wait ${limited.retryAfterSeconds}s and try again.`);
    await runScheduleOptimize(c.db, c.userId, systemClock);
    // the job writes its rows itself, so this call's own count of changes knows nothing of them
    const now = await World.load(c.db, c.userId);
    const suggestions = now.blocksBetween(now.now, now.now + 60 * 86_400_000, true);
    const placed = new Set([...suggestions.map((b) => b.task_id), ...now.blocks.filter((b) => b.status === 'committed' && Date.parse(b.ends_at) > now.now).flatMap((b) => blockTaskIds(b))]);
    const open = [...now.tree.byId.values()].filter((n) => n.node_type === 'task' && n.completed_at === null);
    return {
      suggestions: suggestions.map((b) => ({ ...now.blockView(b), moves_from: b.replaces_block_id ? now.blocks.filter((x) => x.id === b.replaces_block_id).map((x) => now.time(x.starts_at))[0] : null })),
      without_an_estimate: open.filter((n) => n.estimate_minutes === null).length || null,
      found_no_time: open.filter((n) => n.estimate_minutes !== null && !placed.has(n.id)).length || null,
    };
  },
});

export const answerSuggestions = defineTool({
  name: 'answer_suggestions',
  title: 'Accept or reject suggested times',
  description: 'Accept suggested times, which puts them on the Agenda (moving the block they replace), or reject them. Ids are in get_agenda and suggest_schedule.',
  access: 'write',
  commands: ['block.accept_suggestion', 'block.reject_suggestion'],
  input: z.strictObject({ accept: z.union([z.literal('all'), z.array(z.uuid())]).optional(), reject: z.union([z.literal('all'), z.array(z.uuid())]).optional() }),
  async run(a, c) {
    const { world: w, write } = c;
    const all = w.blocks.filter((b) => b.status === 'suggested' && b.superseded_at === null).map((b) => b.id);
    if (a.accept === 'all' && a.reject === 'all') throw new ToolError('Accept all or reject all, not both.');
    const listed = (v: 'all' | string[] | undefined, other: readonly string[]): string[] => (v === 'all' ? all.filter((id) => !other.includes(id)) : (v ?? []));
    const accept = listed(a.accept, Array.isArray(a.reject) ? a.reject : []);
    const reject = listed(a.reject, Array.isArray(a.accept) ? a.accept : []);
    if (accept.length + reject.length === 0) throw new ToolError(all.length ? 'Say which to accept or reject.' : 'There are no suggestions to answer. suggest_schedule makes some.');
    const ids = [...accept, ...reject];
    const results = await write.each(ids.map((id, i) => ({ name: i < accept.length ? 'block.accept_suggestion' : 'block.reject_suggestion', payload: { id } })));
    const now = await c.fresh();
    return {
      accepted: accept.filter((_, i) => results[i] === null).map((id) => now.blockView(now.block(id))),
      rejected: reject.filter((_, i) => results[accept.length + i] === null).length,
      not_done: results.some((r) => r !== null) ? ids.flatMap((id, i) => (results[i] === null ? [] : [{ id, why: results[i] }])) : null,
    };
  },
});

// --- saved plans -------------------------------------------------------------------------------

type PlanRow = typeof agenda_plans.$inferSelect;

async function loadPlans(c: ToolContext): Promise<PlanRow[]> {
  const rows = await c.db.select().from(agenda_plans).where(and(eq(agenda_plans.user_id, c.userId), isNull(agenda_plans.deleted_at)));
  return rows.map(isoRow).sort((a, b) => (a.sort_order < b.sort_order ? -1 : a.sort_order > b.sort_order ? 1 : 0));
}

const planView = (w: World, p: PlanRow) => ({
  id: p.id,
  letter: p.letter,
  name: p.name,
  days: p.dates,
  followed_on: p.active_on,
  tasks: p.slots.map((s) => {
    const t = w.full.byId.get(s.task_id);
    return { task: t ? (w.short(t) ?? t.id) : s.task_id, title: t?.title ?? '(deleted task)', starts: w.time(s.starts_at), minutes: s.minutes };
  }),
});

/** The task blocks a plan arranges on `days`: not locked ones, which never move. */
const calendarSlots = (w: World, days: readonly IsoDate[]): PlanSlot[] =>
  w
    .blocksBetween(dayBounds(days[0]!, w.tz).start, dayBounds(days.at(-1)!, w.tz).end)
    .filter((b) => b.block_kind === 'task' && b.task_id !== null && !b.all_day && b.anchor_type === 'none' && days.includes(calendarDay(Date.parse(b.starts_at), w.tz)))
    .map((b) => ({ task_id: b.task_id!, block_id: b.id, starts_at: b.starts_at, minutes: Math.min(1440, Math.max(1, Math.round((Date.parse(b.ends_at) - Date.parse(b.starts_at)) / MIN))) }));

export const listAgendaPlans = defineTool({
  name: 'list_agenda_plans',
  title: 'Saved Agenda plans',
  description: 'The saved plans: other arrangements of a week or a day to fall back on, each with its tasks and times.',
  access: 'read',
  input: z.strictObject({}),
  async run(_a, c) {
    return { plans: (await loadPlans(c)).map((p) => planView(c.world, p)) };
  },
});

export const saveAgendaPlan = defineTool({
  name: 'save_agenda_plan',
  title: 'Save an Agenda plan',
  description:
    "Save another arrangement of a week or some of its days, to fall back on, or change one by giving `plan`. Its tasks are the ones given, or a copy of those on the Agenda as it is. A plan arranges tasks only: events, breaks and locked blocks stay where they are, whichever plan is followed. Saving never changes the Agenda, and the first plan of a week also keeps the Agenda as it is as plan A. A plan is put to use in the app (Agenda › Plan), which works out what has already passed; to change the Agenda from here use schedule_blocks and update_block.",
  access: 'write',
  commands: ['plan.create', 'plan.update'],
  input: z.strictObject({
    plan: z.uuid().optional(),
    name: z.string().trim().min(1).max(60).optional(),
    week_of: daySchema.optional().describe(`For a new plan: any day of its week. Default: this week. ${DAY}`),
    days: z.array(daySchema).max(7).optional().describe('For a new plan: only these days of the week.'),
    tasks: z.array(z.strictObject({ task: itemRef, starts: timeSchema.describe(TIME), minutes: z.number().int().min(1).max(1440).optional() })).max(200).optional().describe('Replaces the list.'),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const plans = await loadPlans(c);
    const slots = a.tasks?.map((t): PlanSlot => {
      let task;
      try {
        task = w.item(t.task, ['task']);
      } catch (e) {
        if (!(e instanceof ToolError) || !(w.eventNamed(t.task) || w.events.some((b) => b.id === t.task.toLowerCase()))) throw e;
        throw new ToolError(`${e.message} A plan arranges tasks only, and events stay where they are in every plan: leave it out.`);
      }
      return { task_id: task.id, block_id: null, starts_at: new Date(parseTime(t.starts, w.tz)).toISOString(), minutes: t.minutes ?? minutesFor(w, task) };
    });
    const daysOf = (list: readonly PlanSlot[]): IsoDate[] => list.map((s) => calendarDay(Date.parse(s.starts_at), w.tz));
    if (a.plan !== undefined) {
      const p = plans.find((x) => x.id === a.plan);
      if (!p) throw new ToolError(`There is no saved plan with id ${a.plan}.`);
      const dates = slots ? [...new Set([...p.dates, ...daysOf(slots)])].sort() : p.dates;
      if (dates.length > 14) throw new ToolError('A plan covers at most 14 days.');
      const patch = { ...(a.name !== undefined ? { name: a.name } : {}), ...(slots ? { slots, dates } : {}) };
      if (Object.keys(patch).length === 0) throw new ToolError('Nothing to change: give a name or tasks.');
      await write.run({ name: 'plan.update', payload: { id: p.id, ...patch } });
      return planView(w, (await loadPlans(c)).find((x) => x.id === p.id)!);
    }
    const first = weekStart(a.week_of ? parseDay(a.week_of, w.calendarToday) : (slots?.length ? daysOf(slots).sort()[0]! : w.calendarToday));
    const week = Array.from({ length: 7 }, (_, i) => addDays(first, i));
    const dates = a.days?.length ? [...new Set(a.days.map((d) => parseDay(d, w.calendarToday)))].sort() : week;
    const outside = [...dates, ...daysOf(slots ?? [])].find((d) => !week.includes(d));
    if (outside) throw new ToolError(`${outside} is not in the week of ${first}: a plan is for one week.`);
    const commands: Command[] = [];
    const ofWeek = plans.filter((p) => p.dates.some((d) => week.includes(d)));
    let last = ofWeek.at(-1)?.sort_order ?? null;
    const letters = new Set(ofWeek.map((p) => p.letter));
    if (ofWeek.length === 0) {
      last = initialSortOrder();
      letters.add('A');
      commands.push({ name: 'plan.create', payload: { id: write.newId(), letter: 'A', name: 'Plan A', dates: week, active_on: week, slots: calendarSlots(w, week), sort_order: last } });
    }
    const letter = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].find((l) => !letters.has(l));
    if (!letter) throw new ToolError('This week has 26 plans already.');
    const id = write.newId();
    commands.push({ name: 'plan.create', payload: { id, letter, name: a.name ?? `Plan ${letter}`, dates, active_on: [], slots: slots ?? calendarSlots(w, dates), sort_order: sortOrderBetween(last, null) } });
    await write.run(...commands);
    return planView(w, (await loadPlans(c)).find((x) => x.id === id)!);
  },
});

/** How many days an all-day block covers (for the tests). */
export const daysCovered = (b: ScheduleBlock): number => allDayLength(Date.parse(b.starts_at), Date.parse(b.ends_at));

export const agendaTools = [getAgenda, findFreeTime, scheduleBlocks, updateBlock, suggestSchedule, answerSuggestions, listAgendaPlans, saveAgendaPlan];
