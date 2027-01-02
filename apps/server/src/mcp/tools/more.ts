/** Sprints, event tags, Review, analytics, deleting records, and the command catalog itself. */
import {
  addDays,
  ancestorsOf,
  canonicalBurndown,
  COMMAND_NAMES,
  COMMAND_SCHEMAS,
  habitHistory,
  isCommandName,
  loggedTimeByDay,
  type CommandName,
  type IsoDate,
  type Node,
} from '@prisms/core';
import { agenda_plans, automation_rules, blocker_rules, decision_criteria, journal_entries, period_notes, sync_review_items, tag_answers, tag_placements, tags } from '@prisms/db';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';

import { defineTool, isToolName, type ToolContext } from '../tool';
import { clockedHours, DAY, daySchema, hours, itemRef, oneLine, parseDay, round, ToolError } from '../values';
import { isoRow, wordFor, type World } from '../world';
import type { Command } from '../writer';
import { dayRange } from './overview';

// --- sprints -------------------------------------------------------------------------------

function sprintView(w: World, id: string): Record<string, unknown> {
  const s = w.sprints.find((x) => x.id === id)!;
  return {
    id: s.id,
    title: s.title,
    starts: s.starts_on,
    ends: s.ends_on,
    active: (s.starts_on <= w.today && w.today <= s.ends_on) || null,
    items: w.memberships.filter((m) => m.sprint_id === s.id).map((m) => w.full.byId.get(m.node_id)).filter((n): n is Node => !!n).map((n) => ({ id: n.id, ref: w.short(n), type: wordFor(n.node_type), title: w.title(n), percent_done: n.node_type === 'task' ? null : w.percent(n.id), done: n.completed_at !== null || null })),
  };
}

export const listSprints = defineTool({
  name: 'list_sprints',
  title: 'List sprints',
  description: 'Sprints: a named stretch of days and what is to be worked on in it. What is in the active one counts as prioritized. Latest first.',
  access: 'read',
  input: z.strictObject({ active_only: z.boolean().default(false) }),
  async run(a, { world: w }) {
    return { sprints: [...w.sprints].sort((x, y) => (x.starts_on < y.starts_on ? 1 : -1)).filter((s) => !a.active_only || (s.starts_on <= w.today && w.today <= s.ends_on)).map((s) => sprintView(w, s.id)) };
  },
});

export const saveSprint = defineTool({
  name: 'save_sprint',
  title: 'Create a sprint or change what is in it',
  description: 'Create a sprint, or add items to one and take them out by giving `sprint`. A project in a sprint brings its tasks along, and they cannot be taken out one by one. The name and days of a sprint are set when it is made.',
  access: 'write',
  commands: ['sprint.create', 'sprint.add_node', 'sprint.remove_node'],
  input: z.strictObject({ sprint: itemRef.optional(), title: z.string().trim().min(1).max(500).optional(), starts: daySchema.optional().describe(DAY), ends: daySchema.optional(), add: z.array(itemRef).max(100).optional(), remove: z.array(itemRef).max(100).optional() }),
  async run(a, c) {
    const { world: w, write } = c;
    const commands: Command[] = [];
    let id: string;
    if (a.sprint === undefined) {
      if (!a.title || !a.starts || !a.ends) throw new ToolError('A new sprint needs a title, a first day and a last day.');
      const starts = parseDay(a.starts, w.today);
      const ends = parseDay(a.ends, w.today);
      if (ends < starts) throw new ToolError('The sprint ends before it starts.');
      id = write.newId();
      commands.push({ name: 'sprint.create', payload: { id, title: a.title, starts_on: starts, ends_on: ends } });
    } else {
      if (a.title || a.starts || a.ends) throw new ToolError("A sprint's name and days cannot be changed. Make a new one and delete this one.");
      id = w.sprint(a.sprint).id;
    }
    const inIt = new Map(w.memberships.filter((m) => m.sprint_id === id).map((m) => [m.node_id, m.id]));
    for (const ref of a.remove ?? []) {
      const n = w.item(ref);
      const m = inIt.get(n.id);
      if (!m) {
        // what is listed under the sprint may be there only because of what holds it
        const through = ancestorsOf(w.full, n.id).find((x) => inIt.has(x.id));
        if (!through) throw new ToolError(`${w.named(n)} is not in the sprint.`);
        throw new ToolError(`${w.named(n)} is in the sprint only because its ${wordFor(through.node_type)} ${w.named(through)} is, so it cannot be taken out alone. To leave it out, remove the ${wordFor(through.node_type)} and add the tasks that should stay.`);
      }
      commands.push({ name: 'sprint.remove_node', payload: { id: m } });
    }
    for (const ref of a.add ?? []) {
      const n = w.item(ref, ['project', 'milestone', 'task']);
      if (!inIt.has(n.id)) commands.push({ name: 'sprint.add_node', payload: { id: write.newId(), sprint_id: id, node_id: n.id } });
    }
    if (commands.length > 0) await write.run(...commands);
    return sprintView(await c.fresh(), id);
  },
});

// --- event tags ------------------------------------------------------------------------------

async function loadTags(c: ToolContext) {
  const [t, p, a] = await Promise.all([
    c.db.select().from(tags).where(and(eq(tags.user_id, c.userId), isNull(tags.deleted_at))),
    c.db.select().from(tag_placements).where(and(eq(tag_placements.user_id, c.userId), isNull(tag_placements.deleted_at))),
    c.db.select().from(tag_answers).where(and(eq(tag_answers.user_id, c.userId), isNull(tag_answers.deleted_at))),
  ]);
  return { tags: t.map(isoRow), placements: p.map(isoRow), answers: a.map(isoRow) };
}
type Tags = Awaited<ReturnType<typeof loadTags>>;

function tagView(w: World, all: Tags, id: string): Record<string, unknown> {
  const t = all.tags.find((x) => x.id === id)!;
  const on = all.placements.filter((p) => p.tag_id === id && w.blocks.some((b) => b.id === p.block_id));
  const answer = new Map(all.answers.map((x) => [x.placement_id, x.value]));
  return {
    id: t.id,
    label: t.label,
    habit: t.habit_id ? w.habits.find((h) => h.id === t.habit_id)?.title : null,
    yes: on.filter((p) => answer.get(p.id) === 'yes').length,
    no: on.filter((p) => answer.get(p.id) === 'no').length,
    unanswered: on.filter((p) => !answer.has(p.id)).slice(0, 25).map((p) => ({ block: p.block_id, on: w.time(w.block(p.block_id).starts_at), title: w.blockView(w.block(p.block_id))['title'] })),
  };
}

function findTag(all: Tags, ref: string) {
  const k = ref.trim().toLowerCase();
  const t = all.tags.find((x) => x.id === k) ?? all.tags.find((x) => x.label.toLowerCase() === k);
  if (!t) throw new ToolError(`There is no tag "${ref}". ${all.tags.length > 0 ? `There are: ${all.tags.map((x) => x.label).join(', ')}.` : 'There are none yet.'} save_tag makes one.`);
  return t;
}

export const listTags = defineTool({
  name: 'list_tags',
  title: 'List event tags',
  description: 'Event tags: yes-or-no questions put on things on the Agenda ("On time?"), with how they were answered and which still wait for an answer.',
  access: 'read',
  input: z.strictObject({}),
  async run(_a, c) {
    const all = await loadTags(c);
    return { tags: all.tags.map((t) => tagView(c.world, all, t.id)) };
  },
});

export const saveTag = defineTool({
  name: 'save_tag',
  title: 'Create or rename an event tag',
  description: 'Create an event tag (a yes-or-no question to put on things on the Agenda), or rename one by giving `tag`. One tied to a habit counts toward its strict streak.',
  access: 'write',
  commands: ['tag.create', 'tag.rename'],
  input: z.strictObject({ tag: z.string().max(200).optional(), label: z.string().trim().min(1).max(200), habit: itemRef.optional().describe('For a new tag.') }),
  async run(a, c) {
    const { world: w, write } = c;
    const all = await loadTags(c);
    if (all.tags.some((t) => t.label === a.label)) throw new ToolError(`There is a tag "${a.label}" already.`);
    let id: string;
    if (a.tag === undefined) {
      id = write.newId();
      await write.run({ name: 'tag.create', payload: { id, label: a.label, ...(a.habit ? { habit_id: w.habit(a.habit).id } : {}) } });
    } else {
      id = findTag(all, a.tag).id;
      await write.run({ name: 'tag.rename', payload: { id, label: a.label } });
    }
    return tagView(w, await loadTags(c), id);
  },
});

export const tagBlock = defineTool({
  name: 'tag_block',
  title: 'Tag something on the Agenda',
  description: 'Put an event tag on a block, answer it yes or no, clear its answer, or take it off. Answering puts it on first if need be.',
  access: 'write',
  idempotent: true,
  commands: ['tag.place', 'tag.unplace', 'tag.answer', 'tag.clear_answer'],
  input: z.strictObject({ block: z.uuid(), tag: z.string().max(200), answer: z.enum(['yes', 'no', 'clear']).optional(), take_off: z.literal(true).optional() }),
  async run(a, c) {
    const { world: w, write } = c;
    const all = await loadTags(c);
    const tag = findTag(all, a.tag);
    const block = w.block(a.block);
    const placed = all.placements.find((p) => p.block_id === block.id && p.tag_id === tag.id);
    const answered = placed ? all.answers.find((x) => x.placement_id === placed.id) : undefined;
    const commands: Command[] = [];
    if (a.take_off) {
      if (a.answer) throw new ToolError('Answer it or take it off, not both.');
      if (!placed) throw new ToolError(`"${tag.label}" is not on that block.`);
      commands.push({ name: 'tag.unplace', payload: { id: placed.id } });
    } else {
      const placement = placed?.id ?? write.newId();
      if (!placed) commands.push({ name: 'tag.place', payload: { id: placement, block_id: block.id, tag_id: tag.id } });
      if (a.answer === 'clear') {
        if (answered) commands.push({ name: 'tag.clear_answer', payload: { id: answered.id } });
      } else if (a.answer) commands.push({ name: 'tag.answer', payload: { id: answered?.id ?? write.newId(), placement_id: placement, value: a.answer, answered_at: new Date(w.now).toISOString() } });
    }
    if (commands.length > 0) await write.run(...commands);
    return tagView(w, await loadTags(c), tag.id);
  },
});

// --- Review --------------------------------------------------------------------------------------

const openItems = async (c: ToolContext) =>
  (
    await c.db
      .select()
      .from(sync_review_items)
      .where(and(eq(sync_review_items.user_id, c.userId), eq(sync_review_items.status, 'open'), isNull(sync_review_items.deleted_at)))
      .orderBy(desc(sync_review_items.created_at))
  ).map(isoRow);

export const listReviews = defineTool({
  name: 'list_reviews',
  title: 'What waits in Review',
  description: 'What waits for the user in Review: sessions with no focus given yet, unusually long sessions, edits from two devices that clashed (with the text that lost), and changes that were refused.',
  access: 'read',
  input: z.strictObject({ limit: z.number().int().min(1).max(200).default(50) }),
  async run({ limit }, c) {
    const { world: w } = c;
    const items = await openItems(c);
    const sessions = w.entries.filter((e) => w.awaitsReview(e)).sort((a, b) => (a.started_at < b.started_at ? 1 : -1));
    return {
      sessions: sessions.slice(0, limit).map((e) => w.entryView(e)),
      items: items.slice(0, limit).map((i) => ({ id: i.id, kind: i.item_type, title: i.title, at: w.time(i.created_at), detail: oneLine(JSON.stringify(i.detail), 600) })),
      total: sessions.length + items.length,
    };
  },
});

export const closeReviews = defineTool({
  name: 'close_reviews',
  title: 'Clear things from Review',
  description: 'Clear items from Review as resolved (dealt with) or dismissed (nothing to do), and accept waiting sessions as they were logged. To give a session less than its full time use edit_session.',
  access: 'write',
  commands: ['review.resolve', 'review.dismiss', 'timer.review'],
  input: z.strictObject({
    items: z.union([z.literal('all'), z.array(z.uuid())]).optional(),
    as: z.enum(['resolved', 'dismissed']).default('resolved'),
    accept_sessions: z.union([z.literal('all'), z.array(z.uuid())]).optional(),
    focus: z.number().min(0).max(1).default(1).describe('How much of the accepted sessions counts.'),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const items = a.items === 'all' ? (await openItems(c)).map((i) => i.id) : (a.items ?? []);
    const sessions = a.accept_sessions === 'all' ? w.entries.filter((e) => w.awaitsReview(e)).map((e) => e.id) : (a.accept_sessions ?? []);
    const running = sessions.map((id) => w.entry(id)).find((e) => e.ended_at === null);
    if (running) throw new ToolError('One of those sessions is still running. Stop it with clock_out.');
    const commands: Command[] = [
      ...items.map((id): Command => ({ name: a.as === 'resolved' ? 'review.resolve' : 'review.dismiss', payload: { id } })),
      ...sessions.map((id): Command => ({ name: 'timer.review', payload: { entry_id: id, focus_factor: a.focus, completed_session: w.entry(id).completed_session ?? false } })),
    ];
    if (commands.length === 0) throw new ToolError('Nothing to clear: give items or accept_sessions.');
    const results = await write.each(commands);
    const failed = results.filter((r): r is string => r !== null);
    return { cleared: results.length - failed.length, not_done: failed.length > 0 ? failed : null, still_waiting: (await openItems(c)).length + (await c.fresh()).entries.filter((e) => w.awaitsReview(e)).length || null };
  },
});

// --- analytics -------------------------------------------------------------------------------------

export const getAnalytics = defineTool({
  name: 'get_analytics',
  title: 'Analytics',
  description:
    'How a stretch of days went: hours by day, vision and project, tasks finished, focus, estimates against what was logged, and habits kept up, beside the stretch before it. Hours count each session by its focus; `clocked_hours` is the time on the clock, given where it differs. With `project`: also its burndown and the day it would finish at this pace. Default: the last 4 weeks.',
  access: 'read',
  input: z.strictObject({ from: daySchema.optional().describe(DAY), to: daySchema.optional().describe(DAY), project: itemRef.optional() }),
  async run(a, c) {
    const { world: w } = c;
    const range = dayRange(c, a.from, a.to, { from: addDays(w.today, -27), to: w.today });
    const project = a.project ? w.item(a.project, ['project']) : null;
    const length = Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000) + 1;
    const earlier = { from: addDays(range.from, -length), to: addDays(range.from, -1) };
    const logged = loggedTimeByDay(w.full, w.entries, { dayResetHour: w.settings.day_reset_hour, timezone: w.tz }, w.now);
    const mine = (id: string | null): boolean => !project || id === project.id;
    const minutesIn = (r: { from: IsoDate; to: IsoDate }): number => logged.filter((d) => d.date >= r.from && d.date <= r.to).reduce((s, d) => s + d.projects.filter((p) => mine(p.projectId)).reduce((x, p) => x + p.minutes, 0), 0);
    const byProject = new Map<string | null, number>();
    const byDay: Record<string, number> = {};
    for (const d of logged) {
      if (d.date < range.from || d.date > range.to) continue;
      for (const p of d.projects) {
        if (!mine(p.projectId)) continue;
        byProject.set(p.projectId, (byProject.get(p.projectId) ?? 0) + p.minutes);
        byDay[d.date] = (byDay[d.date] ?? 0) + p.minutes;
      }
    }
    const byVision = new Map<string, number>();
    for (const [id, m] of byProject) {
      const p = id ? w.full.byId.get(id) : undefined;
      const v = (p && w.above(p, 'vision')?.title) ?? 'no project';
      byVision.set(v, (byVision.get(v) ?? 0) + m);
    }
    const under = project ? new Set(w.tasksUnder(project.id, true).map((t) => t.id)) : null;
    const finished = (r: { from: IsoDate; to: IsoDate }): Node[] =>
      [...w.full.byId.values()].filter((n) => n.node_type === 'task' && n.completed_at !== null && n.completion_disposition !== 'obsolete' && (!under || under.has(n.id)) && w.dayOf(n.completed_at) >= r.from && w.dayOf(n.completed_at) <= r.to);
    const done = finished(range);
    const sized = done.filter((n) => n.estimate_minutes !== null && (w.logged.get(n.id) ?? 0) > 0);
    const sessions = w.entries.filter((e) => e.ended_at !== null && e.focus_factor !== null && (!under || under.has(e.task_id)) && w.dayOf(e.started_at) >= range.from && w.dayOf(e.started_at) <= range.to);
    const total = Object.values(byDay).reduce((s, m) => s + m, 0);
    const clocked = w.entries.filter((e) => w.full.byId.has(e.task_id) && (!under || under.has(e.task_id)) && w.dayOf(e.started_at) >= range.from && w.dayOf(e.started_at) <= range.to).reduce((s, e) => s + w.wallMinutes(e), 0);
    const top = <K,>(m: Map<K, number>) => [...m].sort((x, y) => y[1] - x[1]);
    const inputs = { completions: w.completions, nodes: [...w.full.byId.values()], entries: w.entries, settings: w.streakSettings };
    let burndown: Record<string, unknown> | null = null;
    if (project) {
      const tasks = w.tasksUnder(project.id, true).filter((t) => t.completion_disposition !== 'obsolete');
      const to = range.to < w.today ? range.to : w.today;
      const b = canonicalBurndown({ tasks, schedule_blocks: w.blocks, settings: w.streakSettings, range: { from: range.from, to } });
      const pace = b.projection.dailyVelocityMinutes;
      // what is left is what is left now: a range that ended before the tasks were entered knows nothing of them
      const open = tasks.filter((t) => t.completed_at === null);
      const left = open.reduce((s, t) => s + (t.estimate_minutes ?? 0), 0);
      const daysToGo = left > 0 && pace > 0 ? Math.ceil(left / pace) : null;
      const added = tasks.filter((t) => w.dayOf(t.created_at) > range.from && w.dayOf(t.created_at) <= to).reduce((s, t) => s + (t.estimate_minutes ?? 0), 0);
      const unsized = open.filter((t) => t.estimate_minutes === null).length;
      burndown = {
        hours_left: hours(left),
        hours_left_at_start: hours(b.days[0]?.remainingMinutes ?? 0),
        hours_left_at_end: to < w.today ? hours(b.days.at(-1)?.remainingMinutes ?? 0) : null,
        hours_added: hours(added) || null,
        hours_done_a_day: hours(pace),
        would_finish: daysToGo !== null && daysToGo <= 36_500 ? addDays(w.today, daysToGo) : null,
        due: project.due_date,
        open_without_an_estimate: unsized || null,
        note: `Hours are estimates, of tasks that have one. hours_left is as of now. A task counts from the day it was entered here, even if it was worked on earlier.${left > 0 && daysToGo === null ? ' No finish day can be given: over these days what was left did not go down.' : ''}`,
      };
    }
    return {
      from: range.from,
      to: range.to,
      project: project?.title,
      percent_done: project ? w.percent(project.id) : null,
      hours: hours(total),
      clocked_hours: clockedHours(clocked, total),
      hours_before: hours(minutesIn(earlier)),
      hours_a_day: round(total / 60 / length, 2),
      by_day: Object.fromEntries(Object.entries(byDay).sort(([x], [y]) => (x < y ? -1 : 1)).map(([d, m]) => [d, hours(m)])),
      by_vision: project ? null : top(byVision).map(([v, m]) => ({ vision: v, hours: hours(m) })),
      by_project: project ? null : top(byProject).map(([id, m]) => ({ project: id ? w.full.byId.get(id)?.title : 'no project', hours: hours(m) })),
      tasks_finished: done.length,
      tasks_finished_before: finished(earlier).length,
      average_focus: w.settings.focus_factor_enabled && sessions.length ? round(sessions.reduce((s, e) => s + e.focus_factor!, 0) / sessions.length, 2) : null,
      estimates: sized.length ? { tasks: sized.length, estimated_hours: hours(sized.reduce((s, n) => s + n.estimate_minutes!, 0)), logged_hours: hours(sized.reduce((s, n) => s + (w.logged.get(n.id) ?? 0), 0)) } : null,
      habits: project
        ? null
        : w.habits.map((h) => {
            const now = habitHistory(h, inputs, range.from, range.to, w.now).stats;
            const was = habitHistory(h, inputs, earlier.from, earlier.to, w.now).stats;
            return { habit: h.title, kept_up_percent: now.rate === null ? null : Math.round(now.rate * 100), before: was.rate === null ? null : Math.round(was.rate * 100) };
          }),
      burndown,
    };
  },
});

// --- deleting what is not in the plan ----------------------------------------------------------------

const KINDS = ['habit', 'block', 'session', 'journal_note', 'period_note', 'sprint', 'event_tag', 'criterion', 'automation', 'blocker', 'agenda_plan'] as const;
type Kind = (typeof KINDS)[number];
const DELETE: Record<Kind, CommandName> = {
  habit: 'habit.delete',
  block: 'block.delete',
  session: 'timer.delete',
  journal_note: 'journal.delete',
  period_note: 'period_note.delete',
  sprint: 'sprint.delete',
  event_tag: 'tag.delete',
  criterion: 'criterion.delete',
  automation: 'rule.delete',
  blocker: 'blocker.delete',
  agenda_plan: 'plan.delete',
};

export const deleteRecord = defineTool({
  name: 'delete_record',
  title: 'Delete a record',
  description:
    'Delete a habit, something on the Agenda, a logged session, a journal note, a week, month or quarter note, a sprint, an event tag, a decision criterion, an automation, a blocker rule or a saved Agenda plan. These cannot be brought back, so be sure it is what the user asked for. (For tasks, projects and the rest of the plan use delete_item, which can be undone.)',
  access: 'write',
  destructive: true,
  commands: Object.values(DELETE),
  input: z.strictObject({ kind: z.enum(KINDS), ids: z.array(z.string().trim().min(1).max(500)).min(1).max(50).describe('Ids. A habit, sprint or event tag also by its name; a journal note by its day.') }),
  async run({ kind, ids }, c) {
    const { world: w, write } = c;
    const own = async (t: typeof decision_criteria | typeof automation_rules | typeof blocker_rules | typeof agenda_plans | typeof period_notes, id: string) => {
      if (!z.uuid().safeParse(id).success) throw new ToolError(`"${id}" is not an id.`);
      const row = (await c.db.select().from(t).where(and(eq(t.id, id), eq(t.user_id, c.userId), isNull(t.deleted_at))).limit(1))[0];
      if (!row) throw new ToolError(`There is no ${kind.replace('_', ' ')} with id ${id}.`);
      return row;
    };
    const find = async (ref: string): Promise<{ id: string; name: string }> => {
      switch (kind) {
        case 'habit': {
          const h = w.habit(ref);
          return { id: h.id, name: h.title };
        }
        case 'block': {
          const b = w.block(ref);
          if (b.status === 'suggested') throw new ToolError('That is a suggestion: reject it with answer_suggestions.');
          return { id: b.id, name: `${String(w.blockView(b)['title'])}, ${w.time(b.starts_at)}` };
        }
        case 'session': {
          const e = w.entry(ref);
          if (e.ended_at === null) throw new ToolError('That timer is still running. Stop it with clock_out first.');
          return { id: e.id, name: `${String(w.entryView(e)['title'])}, ${w.time(e.started_at)}` };
        }
        case 'sprint': {
          const s = w.sprint(ref);
          return { id: s.id, name: s.title };
        }
        case 'event_tag': {
          const t = findTag(await loadTags(c), ref);
          return { id: t.id, name: t.label };
        }
        case 'journal_note': {
          const day = parseDay(ref, w.today);
          const n = (await c.db.select().from(journal_entries).where(and(eq(journal_entries.user_id, c.userId), eq(journal_entries.entry_date, day), isNull(journal_entries.deleted_at))).limit(1))[0];
          if (!n) throw new ToolError(`There is no note on ${day}.`);
          if (n.locked) throw new ToolError(`The note of ${day} is locked. The user locked it to keep it.`);
          return { id: n.id, name: `the note of ${day}` };
        }
        case 'period_note': {
          const n = (await own(period_notes, ref)) as typeof period_notes.$inferSelect;
          if (n.locked) throw new ToolError('That note is locked. The user locked it to keep it.');
          return { id: n.id, name: `the note of the ${n.period} from ${n.starts_on}` };
        }
        case 'agenda_plan': {
          const p = (await own(agenda_plans, ref)) as typeof agenda_plans.$inferSelect;
          if (p.active_on.some((d) => d >= w.today)) throw new ToolError(`"${p.name}" is the plan those days follow now, so it stays.`);
          return { id: p.id, name: p.name };
        }
        case 'criterion':
          return { id: ref, name: ((await own(decision_criteria, ref)) as typeof decision_criteria.$inferSelect).label };
        case 'automation':
          await own(automation_rules, ref);
          return { id: ref, name: 'automation' };
        case 'blocker':
          return { id: ref, name: ((await own(blocker_rules, ref)) as typeof blocker_rules.$inferSelect).label };
      }
    };
    const found = [];
    for (const ref of ids) found.push(await find(ref));
    await write.run(...found.map((f): Command => ({ name: DELETE[kind], payload: { [kind === 'session' ? 'entry_id' : 'id']: f.id } })));
    return { deleted: found.map((f) => f.name) };
  },
});

// --- the catalog ------------------------------------------------------------------------------------

/** Commands that make a row the caller names: an id left out is made here. */
const MAKES: Partial<Record<CommandName, 'id' | 'entry_id'>> = Object.fromEntries([
  ...COMMAND_NAMES.filter((n) => n.endsWith('.create')).map((n) => [n, 'id']),
  ...(['timer.clock_in'] as const).map((n) => [n, 'entry_id']),
  ...(['break.log', 'timezone.change', 'habit.check_off', 'sprint.add_node', 'tag.place', 'step.add'] as const).map((n) => [n, 'id']),
]);

const noCommand = (n: string): string => (isToolName(n) ? `"${n}" is a tool of its own, not a raw command: call it directly.` : `There is no command "${n}". describe_commands without names lists them.`);

/** Said with a command's payload, where it would otherwise lead to work the user never sees. */
const UNSEEN = 'Kept, but no screen of the app shows it now. To group projects in a named box on a roadmap use edit_milestones.';
const NOTES: Partial<Record<CommandName, string>> = {
  'group.create': UNSEEN,
  'group.update': UNSEEN,
  'group.delete': UNSEEN,
  'layout.set_collapsed': 'Kept, but no screen of the app shows it now.',
  'layout.set_position': 'arrange_roadmap does this for a roadmap, by name.',
};

export const describeCommands = defineTool({
  name: 'describe_commands',
  title: 'The command catalog',
  description: 'The raw commands behind every change in Prisms, for run_commands. Without `names`: the list. With them: the exact payload of each, as JSON Schema.',
  access: 'read',
  input: z.strictObject({ names: z.array(z.string()).max(20).optional() }),
  async run({ names }) {
    if (!names?.length) return { commands: COMMAND_NAMES };
    return {
      commands: names.map((n) => {
        if (!isCommandName(n)) throw new ToolError(noCommand(n));
        return { name: n, payload: z.toJSONSchema(COMMAND_SCHEMAS[n], { io: 'input', unrepresentable: 'any' }), id_made_for_you: MAKES[n] ?? null, note: NOTES[n] };
      }),
    };
  },
});

export const runCommands = defineTool({
  name: 'run_commands',
  title: 'Run raw commands',
  description:
    'Send raw commands from the catalog (describe_commands), checked and logged like any other change. Only for what no other tool does: the others also take care of what goes with a change. Commands run in order, and the first one refused stops the rest unless `stop_on_error` is false. An id left out of a command that makes something is made for you and returned.',
  access: 'write',
  destructive: true,
  commands: [...COMMAND_NAMES],
  input: z.strictObject({
    commands: z.array(z.strictObject({ name: z.string(), payload: z.record(z.string(), z.unknown()) })).min(1).max(100),
    stop_on_error: z.boolean().default(true),
  }),
  async run({ commands, stop_on_error }, c) {
    const list = commands.map(({ name, payload }): Command => {
      if (!isCommandName(name)) throw new ToolError(noCommand(name));
      const key = MAKES[name];
      const full = key && payload[key] === undefined ? { ...payload, [key]: c.write.newId() } : payload;
      const parsed = COMMAND_SCHEMAS[name].safeParse(full);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new ToolError(`${name}: ${issue ? `${issue.path.join('.') || 'payload'}: ${issue.message}` : 'the payload is not valid'}. describe_commands shows what it takes. Nothing was run.`);
      }
      return { name, payload: full };
    });
    const made = (x: Command) => (MAKES[x.name] ? { id: x.payload[MAKES[x.name]!] } : {});
    if (stop_on_error) {
      await c.write.run(...list);
      return { done: list.map((x) => ({ name: x.name, ...made(x) })) };
    }
    const results = await c.write.each(list);
    return { results: list.map((x, i) => ({ name: x.name, ...(results[i] === null ? { done: true, ...made(x) } : { done: false, why: results[i] }) })) };
  },
});

export const moreTools = [listSprints, saveSprint, listTags, saveTag, tagBlock, listReviews, closeReviews, getAnalytics, deleteRecord, describeCommands, runCommands];
