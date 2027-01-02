/** The clock: starting and stopping timers, logging and correcting sessions, breaks, and the log itself. */
import { ancestorsOf, asEpochMillis, focusFactorSchema, loggedTimeByDay, MAX_OPEN_TIMERS, type TimeEntry } from '@prisms/core';
import { z } from 'zod';

import { endAfter } from '../actions';
import { defineTool } from '../tool';
import { clockedHours, DAY, daySchema, hours, ITEM, itemRef, page, parseTime, TIME, timeSchema, ToolError } from '../values';
import type { World } from '../world';
import type { Command } from '../writer';
import { dayRange } from './overview';

const focus = focusFactorSchema.describe('How much of the session counts, 0 (none) to 1 (all of it). Changes no total while the focus_factor_enabled setting is off.');
const review = (e: { id: string }, factor: number, completed: boolean): Command => ({ name: 'timer.review', payload: { entry_id: e.id, focus_factor: factor, completed_session: completed } });

/** The session `ref` names: its id, or the running timer of the task it names. With nothing named, the only one running. */
function runningOne(w: World, ref: string | undefined): TimeEntry {
  const running = w.running();
  if (running.length === 0) throw new ToolError('No timer is running.');
  if (ref === undefined) {
    if (running.length === 1) return running[0]!;
    throw new ToolError(`${running.length} timers are running. Say which: ${running.map((e) => w.named(w.full.byId.get(e.task_id)!)).join(', ')}.`);
  }
  const byId = running.find((e) => e.id === ref);
  if (byId) return byId;
  const task = w.item(ref, ['task']);
  const hit = running.find((e) => e.task_id === task.id);
  if (!hit) throw new ToolError(`No timer is running on ${w.named(task)}.`);
  return hit;
}

const past = (w: World, at: number, what: string): number => {
  if (at > w.now + 60_000) throw new ToolError(`${what} is in the future.`);
  return at;
};

export const getTimeLog = defineTool({
  name: 'get_time_log',
  title: 'Logged time',
  description: 'The time clocked between two days: totals by day and by project, and the sessions themselves, newest first. Totals count each session by its focus, and split time where timers ran side by side; `clocked_hours` beside one is the time on the clock, given where it differs. Default: the last 7 days.',
  access: 'read',
  input: z.strictObject({
    from: daySchema.optional().describe(DAY),
    to: daySchema.optional().describe(DAY),
    in: itemRef.optional().describe('Only this task, project, roadmap or vision.'),
    needs_review: z.boolean().optional().describe('Only sessions with no focus given yet.'),
    limit: z.number().int().min(0).max(200).default(50),
    offset: z.number().int().min(0).default(0),
  }),
  async run(a, c) {
    const { world: w } = c;
    const range = dayRange(c, a.from, a.to, { from: w.dayOf(new Date(w.now - 6 * 86_400_000).toISOString()), to: w.today });
    const root = a.in ? w.item(a.in, ['task', 'milestone', 'project', 'roadmap', 'vision']) : null;
    const inside = (taskId: string): boolean => !root || taskId === root.id || ancestorsOf(w.full, taskId).some((x) => x.id === root.id);
    // the split needs every session that overlaps, so the filter comes after it: totals are of whole projects
    const settings = { dayResetHour: w.settings.day_reset_hour, timezone: w.tz };
    const days = loggedTimeByDay(w.full, w.entries, settings, w.now).filter((d) => d.date >= range.from && d.date <= range.to);
    const inDays = w.entries.filter((e) => {
      const d = w.dayOf(e.started_at);
      return d >= range.from && d <= range.to;
    });
    const sessions = inDays.filter((e) => inside(e.task_id) && (!a.needs_review || (e.ended_at !== null && e.focus_factor === null))).sort((x, y) => (x.started_at < y.started_at ? 1 : -1));
    const wholeProjects = !root || root.node_type !== 'task' && root.node_type !== 'milestone';
    const counts = (projectId: string | null): boolean => !root || (projectId !== null && inside(projectId));
    const byProject = new Map<string | null, number>();
    const byDay = days
      .map((d) => ({ day: d.date, minutes: d.projects.filter((p) => counts(p.projectId)).reduce((s, p) => (byProject.set(p.projectId, (byProject.get(p.projectId) ?? 0) + p.minutes), s + p.minutes), 0) }))
      .filter((d) => d.minutes > 0);
    const inScope = inDays.filter((e) => inside(e.task_id) && w.full.byId.has(e.task_id));
    const sum = (list: readonly TimeEntry[], of: (e: TimeEntry) => number): number => list.reduce((s, e) => s + of(e), 0);
    const total = wholeProjects ? byDay.reduce((s, d) => s + d.minutes, 0) : sum(inScope, (e) => w.countedMinutes(e));
    const clockedOn = (id: string | null): number => sum(inScope.filter((e) => (w.above(w.full.byId.get(e.task_id)!, 'project')?.id ?? null) === id), (e) => w.wallMinutes(e));
    const { items, ...rest } = page(sessions, a.limit, a.offset);
    return {
      from: range.from,
      to: range.to,
      total_hours: hours(total),
      clocked_hours: clockedHours(sum(inScope, (e) => w.wallMinutes(e)), total),
      by_day: wholeProjects ? byDay.map((d) => ({ day: d.day, hours: hours(d.minutes) })).sort((x, y) => (x.day < y.day ? -1 : 1)) : null,
      by_project: wholeProjects ? [...byProject].sort((x, y) => y[1] - x[1]).map(([id, m]) => ({ project: id ? w.full.byId.get(id)?.title : 'no project', hours: hours(m), clocked_hours: clockedHours(clockedOn(id), m) })) : null,
      sessions: items.map((e) => w.entryView(e)),
      ...rest,
    };
  },
});

export const clockIn = defineTool({
  name: 'clock_in',
  title: 'Clock in',
  description: `Start a timer on a task. Up to ${MAX_OPEN_TIMERS} can run at once, one per task. \`started\` sets an earlier start.`,
  access: 'write',
  commands: ['timer.clock_in'],
  input: z.strictObject({
    task: itemRef.describe(`The task: ${ITEM}.`),
    started: timeSchema.optional().describe(`Default: now. ${TIME}`),
    force: z.boolean().default(false).describe('Start it even though it is blocked.'),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const task = w.item(a.task, ['task'], 'task (give a capture a project first, with assign_captures)');
    if (w.hidden.has(task.id)) throw new ToolError(`${w.named(task)} is archived or set aside. Bring its roadmap or project back first.`);
    if (w.running().some((e) => e.task_id === task.id)) throw new ToolError(`A timer is already running on ${w.named(task)}.`);
    if (w.running().length >= MAX_OPEN_TIMERS) throw new ToolError(`${MAX_OPEN_TIMERS} timers are running already. Clock out of one first.`);
    const at = a.started ? past(w, parseTime(a.started, w.tz), 'The start') : w.now;
    await write.run({ name: 'timer.clock_in', payload: { entry_id: write.newId(), task_id: task.id, started_at: new Date(at).toISOString(), ...(a.force ? { force: true } : {}) } });
    const now = await c.fresh();
    return { running: now.running().map((e) => now.entryView(e)) };
  },
});

export const clockOut = defineTool({
  name: 'clock_out',
  title: 'Clock out',
  description: 'Stop a running timer, now or at an earlier time. Give `focus` and `completed` to review the session in the same step; without them it waits in Review.',
  access: 'write',
  commands: ['timer.clock_out', 'timer.review'],
  input: z.strictObject({
    timer: itemRef.optional().describe('The task or session id. Not needed when only one runs.'),
    ended: timeSchema.optional().describe(`Default: now. ${TIME}`),
    focus: focus.optional(),
    completed: z.boolean().optional().describe('The task is done: also checks it off.'),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const e = runningOne(w, a.timer);
    const at = a.ended ? past(w, parseTime(a.ended, w.tz), 'The end') : w.now;
    if (a.ended && at <= Date.parse(e.started_at)) throw new ToolError(`It started at ${w.time(e.started_at)}: the end has to be later.`);
    await write.run(
      { name: 'timer.clock_out', payload: { entry_id: e.id, ended_at: endAfter(e.started_at, at) } },
      ...(a.focus !== undefined || a.completed !== undefined ? [review(e, a.focus ?? 1, a.completed ?? false)] : []),
    );
    const now = await c.fresh();
    return { session: now.entryView(now.entry(e.id)), task: now.task(now.item(e.task_id)), left_on_agenda: now.leftOnAgenda([e.task_id]), still_running: now.running().map((x) => now.entryView(x)) };
  },
});

export const logTime = defineTool({
  name: 'log_time',
  title: 'Log past time',
  description: 'Log a session that was not timed: work already done on a task, from one time to another. It is reviewed at once (all of it counts unless `focus` says less).',
  access: 'write',
  commands: ['timer.clock_in', 'timer.clock_out', 'timer.review'],
  input: z.strictObject({
    task: itemRef,
    started: timeSchema.describe(TIME),
    ended: timeSchema.optional().describe('Or give `minutes`.'),
    minutes: z.number().int().min(1).max(1440).optional(),
    focus: focus.default(1),
    completed: z.boolean().default(false).describe('The task was finished in it: also checks it off.'),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const task = w.item(a.task, ['task']);
    if ((a.ended === undefined) === (a.minutes === undefined)) throw new ToolError('Give either `ended` or `minutes`.');
    const start = parseTime(a.started, w.tz);
    const end = past(w, a.ended ? parseTime(a.ended, w.tz) : start + a.minutes! * 60_000, 'The end');
    if (end <= start) throw new ToolError('The session has to end after it starts.');
    if (end - start > 86_400_000) throw new ToolError('A session is at most 24 hours. Log each day by itself.');
    // a session is opened and closed in one go: with a timer on the task, or five running, opening it would end one of those
    if (w.running().some((e) => e.task_id === task.id)) throw new ToolError(`A timer is running on ${w.named(task)}. Clock out of it first.`);
    if (w.running().length >= MAX_OPEN_TIMERS) throw new ToolError(`${MAX_OPEN_TIMERS} timers are running. Clock out of one first.`);
    const id = write.newId();
    await write.run(
      { name: 'timer.clock_in', payload: { entry_id: id, task_id: task.id, started_at: new Date(start).toISOString(), planned: false, force: true } },
      { name: 'timer.clock_out', payload: { entry_id: id, ended_at: new Date(end).toISOString() } },
      review({ id }, a.focus, a.completed),
    );
    const now = await c.fresh();
    return { session: now.entryView(now.entry(id)), task: now.task(now.item(task.id)), left_on_agenda: now.leftOnAgenda([task.id]) };
  },
});

export const editSession = defineTool({
  name: 'edit_session',
  title: 'Correct a session',
  description: 'Correct a logged session: when it started or ended, how much of it counted, or put back the times first recorded. get_time_log has the ids. To take a session off the log use delete_record.',
  access: 'write',
  idempotent: true,
  commands: ['timer.adjust', 'timer.review'],
  input: z.strictObject({
    session: z.uuid(),
    started: timeSchema.optional().describe(TIME),
    ended: timeSchema.optional().describe(TIME),
    restore_times: z.literal(true).optional(),
    focus: focus.optional(),
    completed: z.boolean().optional().describe('The task was finished in it: also checks it off.'),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const e = w.entry(a.session);
    const commands: Command[] = [];
    if (a.restore_times) {
      if (a.started || a.ended) throw new ToolError('restore_times goes alone: leave out started and ended.');
      commands.push({ name: 'timer.adjust', payload: { entry_id: e.id, restore: true } });
    } else if (a.started || a.ended) {
      if (a.ended && e.ended_at === null) throw new ToolError('The timer is still running: stop it with clock_out.');
      const start = a.started ? past(w, parseTime(a.started, w.tz), 'The start') : Date.parse(e.started_at);
      const end = a.ended ? past(w, parseTime(a.ended, w.tz), 'The end') : e.ended_at === null ? w.now : Date.parse(e.ended_at);
      if (end <= start) throw new ToolError('The session has to end after it starts.');
      commands.push({ name: 'timer.adjust', payload: { entry_id: e.id, ...(a.started ? { started_at: new Date(start).toISOString() } : {}), ...(a.ended ? { ended_at: new Date(end).toISOString() } : {}) } });
    }
    if (a.focus !== undefined || a.completed !== undefined) {
      if (e.ended_at === null) throw new ToolError('The timer is still running: stop it with clock_out.');
      commands.push(review(e, a.focus ?? w.recordedFocus(e) ?? 1, a.completed ?? e.completed_session ?? false));
    }
    if (commands.length === 0) throw new ToolError('Nothing to change.');
    await write.run(...commands);
    const now = await c.fresh();
    return { session: now.entryView(now.entry(e.id)), left_on_agenda: a.completed ? now.leftOnAgenda([e.task_id]) : null };
  },
});

export const logBreak = defineTool({
  name: 'log_break',
  title: 'Log a break',
  description: "Record a break that is over. It shows on the Agenda and in the journal's log of the day. To plan one ahead use schedule_blocks with kind \"break\".",
  access: 'write',
  commands: ['break.log'],
  input: z.strictObject({ started: timeSchema.describe(TIME), minutes: z.number().int().min(1).max(240) }),
  async run(a, c) {
    const { world: w, write } = c;
    const start = parseTime(a.started, w.tz);
    const end = past(w, start + a.minutes * 60_000, 'The end of the break');
    const id = write.newId();
    await write.run({ name: 'break.log', payload: { id, started_at: new Date(start).toISOString(), ended_at: new Date(asEpochMillis(end)).toISOString(), planned_minutes: a.minutes } });
    const now = await c.fresh();
    return { break: now.blockView(now.block(id)) };
  },
});

export const timeTools = [getTimeLog, clockIn, clockOut, logTime, editSession, logBreak];
