/**
 * Per-day `.md` archive (D7). Because journal storage is CommonMark text, a
 * day's export is the `content` field VERBATIM — the date lives in the filename;
 * no frontmatter, no conversion, byte-lossless (emoji included).
 * `buildJournalArchive` packages one `.md` per day into a zip via fflate (pure
 * JS: node/browser/Hermes). PURE — the platform supplies the source (the
 * server-sourced export) and the download/share of the returned bytes.
 *
 * Annex L: an entry may carry a derived `day_log`, which `composeDayMarkdown`
 * appends AFTER the verbatim content. The same core function renders the day
 * panel's download and mobile Share, so the archive can never say something the
 * app doesn't.
 */
import { composeDayMarkdown, composePeriodMarkdown, computePeriodLog, quarterOf, type DayLogEntries, type NotePeriod } from '@prisms/core';
import { strToU8, zipSync } from 'fflate';

import { periodGroupLabel, weekFirstDay } from '../model/journal-periods';
import { DEFAULT_WEEK_FORMAT, type WeekFormat } from '../model/week-format';
import { fileStamp } from './file-stamp';

/** A day's note as returned by `GET /sync/journal/export` — the archive input. */
export interface JournalExportEntry {
  entry_date: string; // 'YYYY-MM-DD'
  content: string;
  /** Annex L. Absent when the built-in automation is off or the day has no log. */
  day_log?: DayLogEntries | null;
}

/**
 * V-23: a day becomes a file name, and in the archive a path. Whatever sent it, it has to
 * be a day: `../../x` would be written outside the folder by a careless unzipper.
 */
function dayOf(entryDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(entryDate)) throw new RangeError(`not a day: ${JSON.stringify(String(entryDate).slice(0, 40))}`);
  return entryDate;
}

/** `YYYY-MM-DD.md` — the single-day export filename. */
export const journalDayFilename = (entryDate: string): string => `${dayOf(entryDate)}.md`;

/** A week, month or quarter note, as the same endpoint returns it under `periods`. */
export interface PeriodNoteExportEntry {
  period: NotePeriod;
  starts_on: string; // 'YYYY-MM-DD'
  content: string;
}

/**
 * `2026-12-28-week.md` (by its Monday: week numbers depend on a setting),
 * `2026-12.md`, `2026-Q4.md`.
 */
export function periodNoteFilename(period: NotePeriod, startsOn: string): string {
  const day = dayOf(startsOn);
  if (period === 'week') return `${day}-week.md`;
  return period === 'month' ? `${day.slice(0, 7)}.md` : `${day.slice(0, 4)}-Q${quarterOf(day)}.md`;
}

/** `prisms-journal_<stamp>.zip` — the full-archive download filename. */
export const journalArchiveFilename = (atIso: string): string => `prisms-journal_${fileStamp(atIso)}.zip`;

/**
 * A zip of one `journal/YYYY/YYYY-MM-DD.md` per entry, content UTF-8-encoded
 * VERBATIM (emoji byte-exact via `strToU8`'s TextEncoder). Entries are written in
 * date order so the file layout is deterministic (testable); an empty-content day
 * still emits its (empty) file — which is also how a LOG-ONLY day arrives.
 * Paths are pure ASCII — no zip UTF-8-flag pitfalls.
 *
 * `periods` adds the week, month and quarter notes beside the days, each followed by
 * what was completed in it: read from the same day logs, so nothing more is asked for.
 */
export function buildJournalArchive(
  entries: readonly JournalExportEntry[],
  options: { timezone?: string; periods?: readonly PeriodNoteExportEntry[]; weekFormat?: WeekFormat } = {},
): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  const sorted = [...entries].sort((a, b) => (a.entry_date < b.entry_date ? -1 : a.entry_date > b.entry_date ? 1 : 0));
  for (const e of sorted) {
    const name = journalDayFilename(e.entry_date);
    files[`journal/${name.slice(0, 4)}/${name}`] = strToU8(
      composeDayMarkdown(e.content, e.day_log ?? null, { timezone: options.timezone }),
    );
  }
  const logs = new Map(sorted.flatMap((e) => (e.day_log ? [[e.entry_date, e.day_log] as const] : [])));
  const format = options.weekFormat ?? DEFAULT_WEEK_FORMAT;
  for (const p of options.periods ?? []) {
    const name = periodNoteFilename(p.period, p.starts_on);
    const log = computePeriodLog(logs, p.period, p.starts_on, weekFirstDay(format));
    files[`journal/${name.slice(0, 4)}/${name}`] = strToU8(composePeriodMarkdown(p.content, log, (g) => periodGroupLabel(g, format), { timezone: options.timezone }));
  }
  return zipSync(files);
}
