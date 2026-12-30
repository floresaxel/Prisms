/** Habits, time goals and skills. */
import {
  addDays,
  canonicalPractice,
  canonicalQuota,
  canonicalStreak,
  habitHistory,
  habitStartDate,
  isQuotaHabit,
  isSupportedHabitRrule,
  occurrenceDates,
  periodStart,
  STREAK_MODES,
  type Habit,
  type HabitCompletion,
  type Node,
  type TimeEntry,
} from '@prisms/core';
import { z } from 'zod';

import { defineTool, type ToolContext } from '../tool';
import { DAY, daySchema, hours, itemRef, parseDay, round, ToolError } from '../values';
import type { World } from '../world';
import type { Command } from '../writer';
import { dayRange } from './overview';

type Mode = Habit['streak_mode'];
const PERIOD: Record<Mode, string> = { daily: 'day', perfect_planned: 'day', weekly: 'week', monthly: 'month', quarterly: 'quarter', yearly: 'year' };

/** The occurrence rule that goes with a streak period, as the apps write it. */
const RULE: Record<Mode, string> = { daily: 'FREQ=DAILY', perfect_planned: 'FREQ=DAILY', weekly: 'FREQ=WEEKLY', monthly: 'FREQ=MONTHLY', quarterly: 'FREQ=MONTHLY;INTERVAL=3', yearly: 'FREQ=YEARLY' };

const kindOf = (h: Habit): 'habit' | 'time goal' | 'skill' => (isQuotaHabit(h) ? 'time goal' : h.mastery_target_hours !== null || h.level_thresholds_hours.length > 0 ? 'skill' : 'habit');

const completionOn = (w: World, h: Habit, day: string): HabitCompletion | undefined => w.completions.find((x) => x.habit_id === h.id && x.occurrence_date === day);

/** One habit as it stands on `day`. */
export function habitView(w: World, h: Habit, day = w.today): Record<string, unknown> {
  const inputs = { completions: w.completions, nodes: w.full.byId.size ? [...w.full.byId.values()] : ([] as Node[]), entries: w.entries as readonly TimeEntry[], settings: w.streakSettings };
  const history = habitHistory(h, inputs, day, day, w.now);
  const on = history.days[0];
  const start = habitStartDate(h, w.streakSettings);
  const daily = h.streak_mode === 'daily' || h.streak_mode === 'perfect_planned';
  const period = periodStart(day, h.streak_mode);
  const quota = canonicalQuota(h, inputs.nodes, w.entries, w.streakSettings, w.now);
  const doneInPeriod = quota ? quota.met : daily ? on?.done === true : w.completions.some((x) => x.habit_id === h.id && x.occurrence_date >= start && periodStart(x.occurrence_date, h.streak_mode) === period);
  return {
    id: h.id,
    title: h.title,
    kind: kindOf(h),
    vision: w.full.byId.get(h.vision_id)?.title,
    every: PERIOD[h.streak_mode],
    done: doneInPeriod,
    checked_off_that_day: completionOn(w, h, day) !== undefined || null,
    // a daily habit with a rule of its own (weekdays only, say) is not expected every day
    expected_that_day: day >= start ? (daily ? occurrenceDates(h.rrule, start, day, day).length > 0 : true) : false,
    minutes_that_day: Math.round(on?.minutes ?? 0) || null,
    daily_target_minutes: h.daily_target_minutes,
    goal: quota ? { counts_time_on: w.full.byId.get(h.quota_node_id!)?.title, minutes: Math.round(quota.minutes), of: quota.quotaMinutes } : null,
  };
}

function fullView(w: World, h: Habit): Record<string, unknown> {
  const nodes = [...w.full.byId.values()];
  const streak = canonicalStreak({ habit: h, completions: w.completions, nodes, schedule_blocks: w.blocks, time_entries: w.entries, settings: w.streakSettings }, w.now);
  const practice = kindOf(h) === 'skill' ? canonicalPractice(h, nodes, w.entries) : null;
  return {
    ...habitView(w, h),
    strict: h.streak_mode === 'perfect_planned' || null,
    rule: h.rrule,
    streak: { current: streak.current, longest: streak.longest },
    practice: practice ? { hours: round(practice.hours, 2), level: practice.level, next_level_at_hours: practice.nextThresholdHours, mastery_hours: h.mastery_target_hours } : null,
    since: habitStartDate(h, w.streakSettings),
  };
}

export const listHabits = defineTool({
  name: 'list_habits',
  title: 'List habits',
  description: 'Every habit, time goal and skill: whether it is done for its period, its streak, its target and how far along it is.',
  access: 'read',
  input: z.strictObject({ vision: itemRef.optional() }),
  async run(a, { world: w }) {
    const vision = a.vision ? w.item(a.vision, ['vision']) : null;
    return { today: w.today, habits: w.habits.filter((h) => !vision || h.vision_id === vision.id).map((h) => fullView(w, h)) };
  },
});

export const getHabitHistory = defineTool({
  name: 'get_habit_history',
  title: "A habit's history",
  description: "How a habit went over a range of days: which days it was done, the time put in and how much of the time it was kept up. Default: the last 4 weeks.",
  access: 'read',
  input: z.strictObject({ habit: itemRef, from: daySchema.optional().describe(DAY), to: daySchema.optional().describe(DAY) }),
  async run(a, c) {
    const { world: w } = c;
    const h = w.habit(a.habit);
    const range = dayRange(c, a.from, a.to, { from: addDays(w.today, -27), to: w.today });
    const { days, stats } = habitHistory(h, { completions: w.completions, nodes: [...w.full.byId.values()], entries: w.entries, settings: w.streakSettings }, range.from, range.to, w.now);
    return {
      ...fullView(w, h),
      from: range.from,
      to: range.to,
      kept_up_percent: stats.rate === null ? null : Math.round(stats.rate * 100),
      periods: { kept: stats.satisfiedPeriods, of: stats.periods },
      hours: hours(stats.totalMinutes),
      done_on: days.filter((d) => d.done).map((d) => d.date),
      minutes_by_day: Object.fromEntries(days.filter((d) => d.minutes > 0).map((d) => [d.date, Math.round(d.minutes)])),
    };
  },
});

export const saveHabit = defineTool({
  name: 'save_habit',
  title: 'Create or change a habit',
  description:
    'Create a habit under a vision, or change one by giving `habit`. Three kinds: a plain habit is checked off; a time goal (`time_goal`) is met by the time clocked on its vision or a project in it; a skill (`mastery_hours` or `levels_hours`) adds up practice toward levels. A habit counts from its first day, the day it is made unless `started` says it was kept before that.',
  access: 'write',
  commands: ['habit.create', 'habit.update'],
  input: z.strictObject({
    habit: itemRef.optional(),
    vision: itemRef.optional().describe('For a new habit.'),
    title: z.string().trim().min(1).max(500).optional(),
    started: daySchema.nullable().optional().describe(`The first day it counts from, today or earlier; null: the day it was made. ${DAY}`),
    every: z.enum(STREAK_MODES).optional().describe('How often it has to happen to keep the streak. Default: daily. "perfect_planned" is daily, counting only days when everything planned for it happened.'),
    rule: z.string().max(500).optional().describe('An RRULE for finer control, for example "FREQ=WEEKLY;BYDAY=MO,WE,FR". Default: goes with `every`.'),
    daily_target_minutes: z.number().int().positive().nullable().optional(),
    time_goal: z.strictObject({ counts_time_on: itemRef.describe('Its vision, or a project in it.'), minutes: z.number().int().min(1).max(527_040).describe('Per period.') }).nullable().optional(),
    mastery_hours: z.number().int().positive().nullable().optional(),
    levels_hours: z.array(z.number().int().nonnegative()).max(50).optional().describe('The hours each level is reached at, ascending.'),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    if (a.rule !== undefined && !isSupportedHabitRrule(a.rule)) throw new ToolError(`"${a.rule}" is not a rule a habit can follow. Use FREQ=DAILY, WEEKLY, MONTHLY or YEARLY.`);
    if (a.levels_hours?.some((x, i, l) => i > 0 && x <= l[i - 1]!)) throw new ToolError('levels_hours has to go up.');
    const goal = a.time_goal === undefined ? {} : a.time_goal === null ? { quota_node_id: null, quota_minutes: null } : { quota_node_id: w.item(a.time_goal.counts_time_on, ['vision', 'project']).id, quota_minutes: a.time_goal.minutes };
    const started = a.started == null ? a.started : parseDay(a.started, w.today);
    if (started != null && started > w.today) throw new ToolError('A habit cannot start on a day still to come.');
    const rest = {
      ...(started !== undefined ? { starts_on: started } : {}),
      ...(a.title !== undefined ? { title: a.title } : {}),
      ...(a.daily_target_minutes !== undefined ? { daily_target_minutes: a.daily_target_minutes } : {}),
      ...(a.mastery_hours !== undefined ? { mastery_target_hours: a.mastery_hours } : {}),
      ...(a.levels_hours !== undefined ? { level_thresholds_hours: a.levels_hours } : {}),
      ...goal,
    };
    let id: string;
    if (a.habit === undefined) {
      if (!a.title || !a.vision) throw new ToolError('A new habit needs a title and the vision it serves.');
      const mode = a.every ?? 'daily';
      id = write.newId();
      await write.run({ name: 'habit.create', payload: { id, vision_id: w.item(a.vision, ['vision']).id, ...rest, streak_mode: mode, rrule: a.rule ?? RULE[mode] } });
    } else {
      const h = w.habit(a.habit);
      if (a.vision !== undefined && w.item(a.vision, ['vision']).id !== h.vision_id) throw new ToolError('A habit stays with its vision. Make a new one under the other vision instead.');
      id = h.id;
      const patch = { ...rest, ...(a.every !== undefined ? { streak_mode: a.every } : {}), ...(a.rule !== undefined ? { rrule: a.rule } : a.every !== undefined && a.every !== h.streak_mode ? { rrule: RULE[a.every] } : {}) };
      if (Object.keys(patch).length === 0) throw new ToolError('Nothing to change.');
      await write.run({ name: 'habit.update', payload: { id, ...patch } });
    }
    const now = await c.fresh();
    const saved = now.habit(id);
    const first = habitStartDate(saved, now.streakSettings);
    const before = started === undefined ? [] : now.completions.filter((x) => x.habit_id === id && x.occurrence_date < first);
    return { ...fullView(now, saved), not_counted: before.length > 0 ? `${before.length} check-offs before ${first}: kept, and counted again if the first day is moved back` : null };
  },
});

export const checkHabit = defineTool({
  name: 'check_habit',
  title: 'Check off a habit',
  description: 'Check habits off for today or an earlier day since they started, or take a check-off back with `done: false`. Days before a habit started do not count: if the user kept it then, move its first day with save_habit (`started`) first. A time goal is met by clocked time, not by checking it off.',
  access: 'write',
  idempotent: true,
  commands: ['habit.check_off', 'habit.uncheck'],
  input: z.strictObject({ habits: z.array(itemRef).min(1).max(50), day: daySchema.optional().describe(`Default: today. ${DAY}`), done: z.boolean().default(true) }),
  async run(a, c: ToolContext) {
    const { world: w, write } = c;
    const day = a.day ? parseDay(a.day, w.today) : w.today;
    if (day > w.today) throw new ToolError('A habit cannot be checked off ahead of time.');
    const habits = a.habits.map((x) => w.habit(x));
    // the apps offer no day before a habit began, and one checked off there counts nowhere
    const young = habits.find((h) => a.done && day < habitStartDate(h, w.streakSettings));
    if (young) throw new ToolError(`"${young.title}" began on ${habitStartDate(young, w.streakSettings)}, so ${day} would not count. Nothing was checked off. If the user kept it before then, move its first day with save_habit (started) and check it off again.`);
    const goal = habits.find((h) => a.done && isQuotaHabit(h));
    if (goal) throw new ToolError(`"${goal.title}" is a time goal: log time on ${w.full.byId.get(goal.quota_node_id!)?.title ?? 'what it counts'} instead (clock_in or log_time).`);
    const commands = habits.flatMap((h): Command[] => {
      const has = completionOn(w, h, day);
      if (a.done) return has ? [] : [{ name: 'habit.check_off', payload: { id: write.newId(), habit_id: h.id, occurrence_date: day, completed_at: new Date(w.now).toISOString() } }];
      return w.completions.filter((x) => x.habit_id === h.id && x.occurrence_date === day).map((x) => ({ name: 'habit.uncheck', payload: { id: x.id } }));
    });
    if (commands.length > 0) await write.run(...commands);
    const now = await c.fresh();
    return { day, habits: habits.map((h) => fullView(now, now.habit(h.id))) };
  },
});

export const habitTools = [listHabits, getHabitHistory, saveHabit, checkHabit];
