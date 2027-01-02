/** The day at a glance, finding things, looking one up, the history and the settings. */
import {
  asEpochMillis,
  blockTaskIds,
  DEFAULT_RESERVED_HOURS,
  formatDuration,
  formatHorizon,
  isAsideProject,
  isPersonalVision,
  minutesLeftInDay,
  projectAsideUntil,
  readBudgetStrict,
  readCritical,
  readDurationEstimate,
  readOutcomes,
  readProjectDetails,
  readTaskDefaults,
  readTaskDetails,
  readTaskTemplate,
  readVisionHorizon,
  roadmapArchivedAt,
  roadmapExpiresOn,
  roadmapStanding,
  visionColorOf,
  type Node,
  type NodeType,
} from '@prisms/core';
import { command_log, habits, journal_entries, schedule_blocks, sync_review_items, tags, time_entries } from '@prisms/db';
import { and, desc, eq, gte, ilike, inArray, isNull, or } from 'drizzle-orm';
import { z } from 'zod';

import { defineTool, type ToolContext } from '../tool';
import { clock, DAY, daySchema, dayBounds, hours, ITEM, itemRef, oneLine, parseClock, parseDay, ToolError, without } from '../values';
import { wordFor, type World } from '../world';
import type { Command } from '../writer';
import { habitView } from './habits';

const TYPES = { vision: 'vision', roadmap: 'roadmap', project: 'project', task_group: 'milestone', task: 'task', capture: 'activity', template: 'template' } as const satisfies Record<string, NodeType>;
type TypeWord = keyof typeof TYPES;

const reserved = (w: World) => (w.settings.reserved_hours ?? DEFAULT_RESERVED_HOURS).map((r) => ({ from: clock(r.start), to: clock(r.end) }));

export const getToday = defineTool({
  name: 'get_today',
  title: "Today's overview",
  description:
    "The day at a glance, and the best first call: the account's date, time and timezone, running timers, the Agenda, what is due or overdue, habits still to do, and how much waits in the inbox and in Review. Give `day` to look at another day.",
  access: 'read',
  input: z.strictObject({ day: daySchema.optional().describe(`Default: today. ${DAY}`) }),
  async run({ day: raw }, { world: w, db, userId }) {
    const day = raw ? parseDay(raw, w.today) : w.today;
    const open =[...w.tree.byId.values()].filter((n) => n.node_type === 'task' && n.completed_at === null);
    const captures = [...w.tree.byId.values()].filter((n) => n.node_type === 'activity' && n.completed_at === null);
    const reviews = await db
      .select({ id: sync_review_items.id })
      .from(sync_review_items)
      .where(and(eq(sync_review_items.user_id, userId), eq(sync_review_items.status, 'open'), isNull(sync_review_items.deleted_at)));
    const due = (test: (d: string) => boolean) => open.filter((n) => n.due_date !== null && test(n.due_date)).sort((a, b) => (a.due_date! < b.due_date! ? -1 : 1));
    const overdue = due((d) => d < w.today);
    const isToday = day === w.today;
    return {
      day,
      now: w.time(w.now),
      timezone: w.tz,
      day_starts_at: clock(w.settings.day_reset_hour * 60),
      hours_left_today: isToday ? hours(minutesLeftInDay(w.now, w.streakSettings)) : null,
      reserved_hours: reserved(w),
      running: w.running().map((e) => w.entryView(e)),
      agenda: w.blocksOnDay(day).map((b) => w.blockView(b)),
      due: due((d) => d === day).map((n) => w.task(n)),
      overdue: isToday ? overdue.slice(0, 25).map((n) => w.task(n)) : null,
      overdue_total: isToday && overdue.length > 25 ? overdue.length : null,
      finished: [...w.full.byId.values()].filter((n) => n.node_type === 'task' && n.completed_at !== null && w.dayOf(n.completed_at) === day).map((n) => ({ ref: w.short(n), title: n.title })),
      habits: w.habits.map((h) => habitView(w, h, day)).filter((h) => h.expected_that_day !== false),
      inbox_captures: captures.length || null,
      sessions_to_review: w.entries.filter((e) => w.awaitsReview(e)).length || null,
      open_review_items: reviews.length || null,
    };
  },
});

const SEARCHABLE = ['vision', 'roadmap', 'project', 'task_group', 'task', 'capture', 'template', 'habit', 'journal', 'event', 'sprint', 'event_tag'] as const;

export const search = defineTool({
  name: 'search',
  title: 'Search Prisms',
  description: 'Find anything by words in its title, description, checklist or note: visions, roadmaps, projects, task groups, tasks, captures, templates, habits, journal notes, events on the Agenda, sprints and event tags. Every word has to appear, whole or as part of a longer one. Returns ids to use with the other tools.',
  access: 'read',
  input: z.strictObject({
    query: z.string().trim().min(1).max(200),
    types: z.array(z.enum(SEARCHABLE)).optional().describe('Only these kinds. Default: all.'),
    include_done: z.boolean().default(false).describe('Also finished tasks and archived work.'),
    limit: z.number().int().min(1).max(100).default(25),
  }),
  async run({ query, types, include_done, limit }, { world: w, db, userId }) {
    const words = query.toLowerCase().split(/\s+/);
    const has = (...text: string[]): boolean => {
      const all = text.join('\n').toLowerCase();
      return words.every((x) => all.includes(x));
    };
    const want = (t: (typeof SEARCHABLE)[number]): boolean => !types || types.includes(t);
    const phrase = query.toLowerCase();
    const hits: { rank: number; at: string; row: Record<string, unknown> }[] = [];
    const rankOf = (title: string): number => (title.toLowerCase() === phrase ? 0 : title.toLowerCase().includes(phrase) ? 1 : has(title) ? 2 : 3);
    let leftOut = 0;
    const wordOf = new Map(Object.entries(TYPES).map(([k, v]) => [v as NodeType, k as TypeWord]));
    for (const n of w.full.byId.values()) {
      const type = wordOf.get(n.node_type)!;
      if (!want(type)) continue;
      const title = w.title(n);
      const steps = (w.steps.get(n.id) ?? []).map((s) => s.title);
      if (!has(title, w.short(n) ?? '', n.description, ...steps)) continue;
      if (!include_done && (n.completed_at !== null || w.hidden.has(n.id))) {
        leftOut += 1;
        continue;
      }
      const rank = rankOf(title);
      hits.push({
        rank,
        at: n.updated_at,
        row: { type, id: n.id, ref: w.short(n), title, path: w.path(n), done: n.completed_at !== null || null, ...w.away(n), ...(roadmapArchivedAt(n) !== null ? { archived: true } : {}), due: n.due_date, found_in: rank === 3 ? oneLine(n.description, 160) : null },
      });
    }
    if (want('habit')) for (const h of w.habits) if (has(h.title)) hits.push({ rank: h.title.toLowerCase() === phrase ? 0 : 1, at: h.updated_at, row: { type: 'habit', id: h.id, title: h.title } });
    if (want('sprint')) for (const s of w.sprints) if (has(s.title)) hits.push({ rank: rankOf(s.title), at: s.updated_at, row: { type: 'sprint', id: s.id, title: s.title, starts: s.starts_on, ends: s.ends_on } });
    if (want('event')) {
      for (const b of w.events) {
        if (!has(b.title!, b.note ?? '')) continue;
        const rank = rankOf(b.title!);
        const v = w.blockView(b);
        hits.push({ rank, at: b.updated_at, row: { type: 'event', id: b.id, title: b.title, starts: v['starts'], ends: v['ends'], first_day: v['first_day'], last_day: v['last_day'], found_in: rank === 3 ? oneLine(b.note ?? '', 160) : null } });
      }
    }
    if (want('event_tag')) {
      const all = await db.select().from(tags).where(and(eq(tags.user_id, userId), isNull(tags.deleted_at)));
      for (const t of all) if (has(t.label)) hits.push({ rank: rankOf(t.label), at: t.updated_at, row: { type: 'event_tag', id: t.id, title: t.label } });
    }
    if (want('journal')) {
      const like = (s: string) => `%${s.replace(/[\\%_]/g, '\\$&')}%`;
      const notes = await db
        .select()
        .from(journal_entries)
        .where(and(eq(journal_entries.user_id, userId), isNull(journal_entries.deleted_at), ...words.map((x) => or(ilike(journal_entries.content, like(x)), ilike(journal_entries.title, like(x))))))
        .orderBy(desc(journal_entries.entry_date))
        .limit(limit);
      for (const j of notes) {
        const at = Math.max(0, j.content.toLowerCase().indexOf(words[0]!) - 60);
        hits.push({ rank: 2, at: j.entry_date, row: { type: 'journal', day: j.entry_date, title: j.title, found_in: oneLine(j.content.slice(at), 200) } });
      }
    }
    hits.sort((a, b) => a.rank - b.rank || (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    return {
      results: hits.slice(0, limit).map((h) => h.row),
      total: hits.length,
      left_out: leftOut > 0 ? `${leftOut} more ${leftOut === 1 ? 'is' : 'are'} finished, archived or set aside: include_done shows them` : null,
      // nothing found reads as "there is none", and it may only be another form of the word
      tip: hits.length === 0 && leftOut === 0 ? 'Nothing has every one of these words. Try fewer, or a shorter form: "pack" finds "packing" too, but not the other way round.' : null,
    };
  },
});

/** What a project keeps beside its columns, named as save_project takes it. */
export function projectDetails(w: World, p: Node): Record<string, unknown> {
  const d = readProjectDetails(p.attributes);
  const defaults = readTaskDefaults(p.attributes);
  const roadmap = w.above(p, 'roadmap');
  const outcome = d.outcomeId && roadmap ? readOutcomes(roadmap.attributes).find((o) => o.id === d.outcomeId) : undefined;
  return {
    status_note: d.statusNote,
    why: d.why,
    done_when: d.doneWhen,
    size: d.size,
    delivers_outcome: outcome ? { id: outcome.id, name: outcome.name } : null,
    tags: d.tags,
    links: d.links.map((l) => ({ label: l.label, url: l.url })),
    critical: readCritical(p.attributes) || null,
    strict_budget: readBudgetStrict(p.attributes) || null,
    expected_duration: formatDuration(readDurationEstimate(p.attributes)),
    set_aside: isAsideProject(p) || null,
    set_aside_until: projectAsideUntil(p),
    task_defaults: { estimate_minutes: defaults.estimateMinutes, description: defaults.description, location: defaults.location, steps: defaults.steps },
  };
}

function detail(w: World, n: Node): Record<string, unknown> {
  const base = { type: wordFor(n.node_type).replace(' ', '_'), path: w.path(n), description: n.description, created: w.time(n.created_at) };
  switch (n.node_type) {
    case 'task':
    case 'activity': {
      const d = readTaskDetails(n.attributes);
      const project = w.above(n, 'project');
      const group = w.above(n, 'milestone');
      const outcome = d.outcomeId && project ? readOutcomes(project.attributes).find((o) => o.id === d.outcomeId) : undefined;
      const sessions = w.entries.filter((e) => e.task_id === n.id).sort((a, b) => (a.started_at < b.started_at ? 1 : -1));
      return {
        ...w.task(n),
        ...base,
        project_id: project?.id,
        task_group: group ? { id: group.id, title: group.title } : null,
        location: d.location,
        color: d.agendaColor,
        outcome: outcome ? { id: outcome.id, name: outcome.name } : null,
        steps: (w.steps.get(n.id) ?? []).map((s) => ({ id: s.id, title: s.title, done: s.done })),
        ...w.links(n.id),
        agenda: w.blocks.filter((b) => blockTaskIds(b).includes(n.id) && b.status === 'committed').sort((a, b) => (a.starts_at < b.starts_at ? -1 : 1)).map((b) => ({ id: b.id, starts: w.time(b.starts_at), ends: w.time(b.ends_at), locked: b.anchor_type !== 'none' || null })),
        sessions: sessions.slice(0, 20).map((e) => w.entryView(e)),
        sessions_total: sessions.length > 20 ? sessions.length : null,
        sprints: w.memberships.filter((m) => m.node_id === n.id).map((m) => w.sprints.find((s) => s.id === m.sprint_id)?.title).filter(Boolean),
      };
    }
    case 'project': {
      const groups = w.children(n.id, true).filter((c) => c.node_type === 'milestone');
      const direct = w.children(n.id, true).filter((c) => c.node_type === 'task');
      return {
        ...w.project(n),
        ...base,
        ...projectDetails(w, n),
        outcomes: readOutcomes(n.attributes).map((o) => ({ id: o.id, name: o.name, statement: o.statement })),
        ...w.links(n.id),
        task_groups: groups.map((g) => ({ id: g.id, title: g.title, due: g.due_date, percent_done: w.percent(g.id), tasks: w.children(g.id, true).map((t) => w.task(t)) })),
        tasks: direct.map((t) => w.task(t)),
      };
    }
    case 'milestone':
      return { id: n.id, title: n.title, ...base, starts: n.start_date, due: n.due_date, percent_done: w.percent(n.id), ...w.links(n.id), tasks: w.children(n.id, true).map((t) => w.task(t)) };
    case 'roadmap':
      return { id: n.id, title: w.title(n), ...base, standing: roadmapStanding(w.full, n), expires_on: roadmapExpiresOn(n), percent_done: w.percent(n.id), projects: w.children(n.id, true).map((p) => w.project(p)), more: 'get_roadmap has its outcomes, milestones and decisions.' };
    case 'vision':
      return {
        id: n.id,
        title: n.title,
        ...base,
        color: visionColorOf(n),
        horizon: formatHorizon(readVisionHorizon(n.attributes)),
        personal: isPersonalVision(n) || null,
        percent_done: w.percent(n.id),
        roadmaps: w.children(n.id, true).map((r) => ({ id: r.id, title: w.title(r), standing: roadmapStanding(w.full, r), percent_done: w.percent(r.id), projects: w.children(r.id, true).length })),
        habits: w.habits.filter((h) => h.vision_id === n.id).map((h) => ({ id: h.id, title: h.title })),
      };
    case 'template': {
      const t = readTaskTemplate(n);
      return { id: n.id, ref: t.ref, title: t.title, description: t.description, type: 'template', estimate_minutes: t.estimateMinutes, location: t.location, steps: t.steps };
    }
  }
}

export const getItem = defineTool({
  name: 'get_item',
  title: 'Look one item up',
  description: 'Everything about one vision, roadmap, project, task group, task, capture or template: its details, what is in it, its checklist, what it waits on and holds up, its times on the Agenda and its logged sessions.',
  access: 'read',
  input: z.strictObject({ item: itemRef.describe(`The item: ${ITEM}.`) }),
  async run({ item }, { world: w }) {
    return detail(w, w.item(item));
  },
});

// --- history ----------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * What the ids in some commands stand for, in words, deleted rows included: a moved
 * block or a stopped timer names only itself, which tells a reader nothing.
 */
async function namesIn({ db, userId, world: w }: ToolContext, payloads: readonly Record<string, unknown>[]): Promise<(v: unknown) => string | null> {
  const ids = [...new Set(payloads.flatMap((p) => Object.values(p)).filter((v): v is string => typeof v === 'string' && UUID.test(v)))];
  const nodes = new Map(w.allNodes.map((n) => [n.id, n]));
  const item = (id: string | null): string | null => {
    const n = id === null ? undefined : nodes.get(id);
    return n ? `${w.short(n) ?? wordFor(n.node_type)} ${oneLine(w.title(n), 80)}` : null;
  };
  const names = new Map<string, string>();
  if (ids.length > 0) {
    const [blocks, entries, habitRows, notes] = await Promise.all([
      db.select().from(schedule_blocks).where(and(eq(schedule_blocks.user_id, userId), inArray(schedule_blocks.id, ids))),
      db.select().from(time_entries).where(and(eq(time_entries.user_id, userId), inArray(time_entries.id, ids))),
      db.select().from(habits).where(and(eq(habits.user_id, userId), inArray(habits.id, ids))),
      db.select().from(journal_entries).where(and(eq(journal_entries.user_id, userId), inArray(journal_entries.id, ids))),
    ]);
    for (const b of blocks) names.set(b.id, `Agenda: ${item(b.task_id) ?? oneLine(b.title ?? 'Break', 80)}`);
    for (const e of entries) names.set(e.id, `session on ${item(e.task_id) ?? 'a task'}`);
    for (const h of habitRows) names.set(h.id, `habit ${oneLine(h.title, 80)}`);
    for (const j of notes) names.set(j.id, `journal ${j.entry_date}`);
  }
  return (v) => (typeof v !== 'string' ? null : (item(v) ?? names.get(v) ?? (DATE.test(v) ? `journal ${v}` : null)));
}

/**
 * The log newest first. `applied_at` is the database's clock, which can be set back by a few
 * seconds under it (Docker's does), so what one device did keeps the order of its own logical
 * clock, in the places its changes hold among the others'.
 */
export function inOrder<T extends { device_id: string; hlc: string }>(rows: readonly T[]): T[] {
  const own = new Map<string, T[]>();
  for (const r of rows) own.set(r.device_id, [...(own.get(r.device_id) ?? []), r]);
  for (const list of own.values()) list.sort((a, b) => (a.hlc < b.hlc ? 1 : a.hlc > b.hlc ? -1 : 0));
  return rows.map((r) => own.get(r.device_id)!.shift()!);
}

export const getChanges = defineTool({
  name: 'get_changes',
  title: 'Recent changes',
  description: 'What was changed lately and by which device or assistant, newest first: the log every change goes through. Useful to see what this assistant did, or what happened since a day.',
  access: 'read',
  input: z.strictObject({
    since: daySchema.optional().describe(`Only from this day on. ${DAY}`),
    mine: z.boolean().default(false).describe('Only changes made through this connection.'),
    include_rejected: z.boolean().default(false),
    limit: z.number().int().min(1).max(200).default(50),
  }),
  async run({ since, mine, include_rejected, limit }, c) {
    const { db, userId, world: w } = c;
    const from = since ? new Date(dayBounds(parseDay(since, w.today), w.tz).start).toISOString() : null;
    const found = await db
      .select()
      .from(command_log)
      .where(
        and(
          eq(command_log.user_id, userId),
          include_rejected ? undefined : eq(command_log.result, 'applied'),
          from ? gte(command_log.applied_at, from) : undefined,
          mine ? eq(command_log.device_id, c.write.deviceId) : undefined,
        ),
      )
      .orderBy(desc(command_log.applied_at), desc(command_log.id))
      .limit(limit + 25);
    const rows = inOrder(found).slice(0, limit);
    const nameOf = await namesIn(c, rows.map((r) => (r.payload ?? {}) as Record<string, unknown>));
    return {
      changes: rows.map((r) => {
        const p = (r.payload ?? {}) as Record<string, unknown>;
        return {
          at: w.time(new Date(r.applied_at).getTime()),
          change: r.name,
          item: ['task_id', 'habit_id', 'id', 'entry_id', 'block_id', 'node_id', 'successor_id', 'entry_date'].map((k) => nameOf(p[k])).find(Boolean) ?? null,
          by: r.client_version?.startsWith('mcp/') ? `assistant: ${r.client_version.slice(4)}` : r.device_id.split('-')[0],
          with: oneLine(JSON.stringify(without(p, 'id')), 300),
          rejected: r.reject_reason,
        };
      }),
    };
  },
});

// --- settings ---------------------------------------------------------------------------

const settingsView = (w: World) => ({
  timezone: w.tz,
  timezone_follows_device: w.settings.timezone_follow_device,
  day_starts_at_hour: w.settings.day_reset_hour,
  reserved_hours: reserved(w),
  journal_day_log: w.settings.journal_day_log,
  focus_factor_enabled: w.settings.focus_factor_enabled,
  weather_location: w.settings.weather_location,
});

export const getSettings = defineTool({
  name: 'get_settings',
  title: 'Settings',
  description: "The account's settings: timezone, the hour a day starts, reserved hours (when nothing is scheduled), the journal's day log, whether sessions count by their focus, and the weather location.",
  access: 'read',
  input: z.strictObject({}),
  async run(_args, { world: w }) {
    return settingsView(w);
  },
});

export const updateSettings = defineTool({
  name: 'update_settings',
  title: 'Change settings',
  description: "Change the account's settings. Only what is given changes. They apply on every device, so change them only when asked to.",
  access: 'write',
  idempotent: true,
  commands: ['settings.update', 'timezone.change'],
  input: z.strictObject({
    timezone: z.string().min(1).max(100).optional().describe('An IANA name, for example "Europe/Madrid". Also turns off following the device, or the next device would change it back.'),
    timezone_follows_device: z.boolean().optional(),
    day_starts_at_hour: z.number().int().min(0).max(23).optional().describe('The hour "today" becomes the next day. 4 means a session at 1 am still counts for yesterday.'),
    reserved_hours: z
      .array(z.strictObject({ from: z.string(), to: z.string() }))
      .max(12)
      .nullable()
      .optional()
      .describe('The hours kept free of work, as HH:mm ranges that may cross midnight. The whole list is replaced; [] reserves nothing, null goes back to 20:00 to 08:00.'),
    journal_day_log: z.boolean().optional().describe('Show the generated log of the day under each journal note.'),
    focus_factor_enabled: z.boolean().optional().describe('Count each session by its focus. Off: every session counts in full, past ones too, and clocking out does not ask. The focus already given is kept for when it is back on.'),
    weather_location: z.strictObject({ lat: z.number(), lon: z.number(), label: z.string().max(200) }).nullable().optional(),
  }),
  async run(a, { write, world: w, fresh }) {
    const commands: Command[] = [];
    const patch: Record<string, unknown> = {};
    if (!Object.values(a).some((v) => v !== undefined)) throw new ToolError('Say what to change: give at least one setting.');
    if (a.timezone !== undefined) {
      if (a.timezone !== w.tz) commands.push({ name: 'timezone.change', payload: { id: write.newId(), changed_at: new Date().toISOString(), from_timezone: w.tz, to_timezone: a.timezone, cause: 'manual' } });
      // also when it is that timezone already: the next device would change it all the same
      if (w.settings.timezone_follow_device) patch['timezone_follow_device'] = false;
    }
    if (a.timezone_follows_device !== undefined) patch['timezone_follow_device'] = a.timezone_follows_device;
    if (a.day_starts_at_hour !== undefined) patch['day_reset_hour'] = a.day_starts_at_hour;
    if (a.journal_day_log !== undefined) patch['journal_day_log'] = a.journal_day_log;
    if (a.focus_factor_enabled !== undefined) patch['focus_factor_enabled'] = a.focus_factor_enabled;
    if (a.weather_location !== undefined) patch['weather_location'] = a.weather_location;
    if (a.reserved_hours !== undefined) {
      patch['reserved_hours'] = a.reserved_hours?.map((r) => ({ start: parseClock(r.from), end: parseClock(r.to) })) ?? null;
    }
    if (Object.keys(patch).length > 0) commands.push({ name: 'settings.update', payload: patch });
    if (commands.length > 0) await write.run(...commands);
    return settingsView(await fresh());
  },
});

/**
 * The days a tool that takes `from` and `to` covers, and their calendar bounds.
 * `today`: what "today" means there (the Agenda's is the calendar's).
 */
export function dayRange(c: ToolContext, from: string | undefined, to: string | undefined, fallback: { from: string; to: string }, today = c.world.today): { from: string; to: string; start: number; end: number } {
  const w = c.world;
  const a = from ? parseDay(from, today) : fallback.from;
  const b = to ? parseDay(to, today) : from ? (a > fallback.to ? a : fallback.to) : fallback.to;
  if (b < a) throw new ToolError(`The range ends (${b}) before it starts (${a}).`);
  if ((Date.parse(b) - Date.parse(a)) / 86_400_000 > 400) throw new ToolError('Give a range of at most 400 days.');
  return { from: a, to: b, start: asEpochMillis(dayBounds(a, w.tz).start), end: asEpochMillis(dayBounds(b, w.tz).end) };
}

export const overviewTools = [getToday, search, getItem, getChanges, getSettings, updateSettings];
