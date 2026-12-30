/** The journal: a note on any day, and the log Prisms keeps of what the day held. */
import { appendJournalText, computeDayLogsByDate, isDayLogEmpty, MAX_JOURNAL_CONTENT_LENGTH, normalizeJournalTag, renderDayLogMarkdown, type DayLogEntries } from '@prisms/core';
import { breaks, journal_entries, timezone_changes } from '@prisms/db';
import { and, eq, gte, isNull, lte } from 'drizzle-orm';
import { z } from 'zod';

import { defineTool, type ToolContext } from '../tool';
import { DAY, daySchema, parseDay, ToolError } from '../values';
import { isoRow, type World } from '../world';
import type { Command } from '../writer';
import { dayRange } from './overview';

type Note = typeof journal_entries.$inferSelect;

async function notesBetween(c: ToolContext, from: string, to: string): Promise<Note[]> {
  const rows = await c.db
    .select()
    .from(journal_entries)
    .where(and(eq(journal_entries.user_id, c.userId), isNull(journal_entries.deleted_at), gte(journal_entries.entry_date, from), lte(journal_entries.entry_date, to)))
    .orderBy(journal_entries.entry_date);
  return rows.map(isoRow);
}

/** What Prisms wrote down by itself for each day: planned, clocked, finished, breaks. */
async function dayLogs(c: ToolContext, w: World): Promise<Map<string, DayLogEntries>> {
  const [old, zones] = await Promise.all([
    c.db.select().from(breaks).where(and(eq(breaks.user_id, c.userId), isNull(breaks.deleted_at))),
    c.db.select().from(timezone_changes).where(and(eq(timezone_changes.user_id, c.userId), isNull(timezone_changes.deleted_at))),
  ]);
  return computeDayLogsByDate(
    { nodes: w.allNodes, blocks: w.blocks, timeEntries: w.entries, breaks: old.map(isoRow), timezoneChanges: zones.map(isoRow) },
    { dayResetHour: w.settings.day_reset_hour, timezone: w.tz },
  );
}

const noteView = (w: World, n: Note) => ({ title: n.title, tags: n.tags, locked: n.locked || null, text: n.content, updated: w.time(n.updated_at) });

export const getJournal = defineTool({
  name: 'get_journal',
  title: 'Read the journal',
  description: 'The notes of one day or a range, with the log of what each day held (planned, clocked, finished, breaks). Default: today. To look for words in all of them use search with types ["journal"].',
  access: 'read',
  input: z.strictObject({
    from: daySchema.optional().describe(`${DAY}. Alone: only that day.`),
    to: daySchema.optional().describe(DAY),
    tag: z.string().max(200).optional().describe('Only notes with this tag.'),
    day_log: z.boolean().default(true).describe('Include the log of each day.'),
  }),
  async run(a, c) {
    const { world: w } = c;
    const from = a.from ? parseDay(a.from, w.today) : w.today;
    const range = dayRange(c, from, a.to ?? from, { from, to: from });
    const tag = a.tag === undefined ? null : normalizeJournalTag(a.tag);
    const notes = (await notesBetween(c, range.from, range.to)).filter((n) => tag === null || n.tags.includes(tag));
    const logs = a.day_log ? await dayLogs(c, w) : new Map<string, DayLogEntries>();
    const byDay = new Map(notes.map((n) => [n.entry_date, n]));
    const days = [...new Set([...byDay.keys(), ...(tag === null ? [...logs.keys()].filter((d) => d >= range.from && d <= range.to && !isDayLogEmpty(logs.get(d))) : [])])].sort();
    return {
      from: range.from,
      to: range.to,
      days: days.map((d) => {
        const note = byDay.get(d);
        const log = logs.get(d);
        return { day: d, note: note ? noteView(w, note) : null, day_log: log && !isDayLogEmpty(log) ? renderDayLogMarkdown(log, { timezone: w.tz }) : null };
      }),
    };
  },
});

const MAX_APPEND = 2_000;

export const writeJournal = defineTool({
  name: 'write_journal',
  title: 'Write in the journal',
  description:
    "Write in a day's note (Markdown). `append` adds to the end and is the safe choice; `edits` changes exact pieces of what is there; `replace` rewrites the whole note, so read it first. Also sets its title, tags and lock. A locked note is not changed unless `locked: false` is given.",
  access: 'write',
  commands: ['journal.append', 'journal.write', 'journal.set_title', 'journal.set_tags', 'journal.set_locked'],
  input: z.strictObject({
    day: daySchema.optional().describe(`Default: today. ${DAY}`),
    append: z.string().min(1).max(MAX_JOURNAL_CONTENT_LENGTH).optional(),
    edits: z.array(z.strictObject({ find: z.string().min(1).describe('Text that appears exactly once in the note.'), with: z.string() })).max(50).optional(),
    replace: z.string().min(1).max(MAX_JOURNAL_CONTENT_LENGTH).optional(),
    title: z.string().max(500).optional().describe("'' goes back to untitled."),
    tags: z.array(z.string().max(200)).max(20).optional().describe('Replaces the list.'),
    locked: z.boolean().optional(),
  }),
  async run(a, c) {
    const { world: w, write } = c;
    const day = a.day ? parseDay(a.day, w.today) : w.today;
    if ([a.append, a.edits, a.replace].filter((x) => x !== undefined).length > 1) throw new ToolError('Give one of append, edits or replace.');
    const note = (await notesBetween(c, day, day))[0];
    const writes = a.append !== undefined || a.edits !== undefined || a.replace !== undefined;
    if (note?.locked && a.locked !== false && (writes || a.title !== undefined || a.tags !== undefined)) throw new ToolError(`The note of ${day} is locked. The user locked it to keep it as it is; only unlock it (locked: false) if they ask.`);
    if (!note && a.append === undefined && a.replace === undefined) throw new ToolError(`There is no note on ${day} yet. Give it text with append.`);
    const id = note?.id ?? write.newId();
    const commands: Command[] = [];
    if (a.locked === false && note?.locked) commands.push({ name: 'journal.set_locked', payload: { id, locked: false } });
    const put = (content: string): void => {
      if (content.length > MAX_JOURNAL_CONTENT_LENGTH) throw new ToolError('The note would be too long.');
      commands.push({ name: 'journal.write', payload: { id, entry_date: day, content } });
    };
    if (a.append !== undefined) {
      // the server appends to the note as it holds it, so nothing written meanwhile is lost
      if (a.append.length <= MAX_APPEND) commands.push({ name: 'journal.append', payload: { id, entry_date: day, text: a.append } });
      else put(appendJournalText(note?.content, a.append));
    } else if (a.replace !== undefined) put(a.replace);
    else if (a.edits) {
      let text = note!.content;
      for (const e of a.edits) {
        const n = text.split(e.find).length - 1;
        if (n !== 1) throw new ToolError(n === 0 ? `The note does not contain "${e.find.slice(0, 80)}".` : `"${e.find.slice(0, 80)}" appears ${n} times in the note. Give more of the text around it.`);
        text = text.replace(e.find, () => e.with);
      }
      if (text.trim() === '') throw new ToolError('That would leave the note empty. Delete it with delete_record instead.');
      put(text);
    }
    if (a.title !== undefined) commands.push({ name: 'journal.set_title', payload: { id, title: a.title } });
    if (a.tags !== undefined) commands.push({ name: 'journal.set_tags', payload: { id, tags: a.tags } });
    if (a.locked === true) commands.push({ name: 'journal.set_locked', payload: { id, locked: true } });
    if (commands.length === 0) throw new ToolError('Nothing to change.');
    await write.run(...commands);
    return { day, note: noteView(w, (await notesBetween(c, day, day))[0]!) };
  },
});

export const journalTools = [getJournal, writeJournal];
