/**
 * The note of a week, a month or a quarter on the Journal screen: the same panel as a
 * day's note, and under it what was completed in those dates. Only that: no clocked
 * time, no schedule, no breaks, which stay on the days they belong to.
 *
 * A week lists its days, a month its weeks, a quarter its months, and each of those
 * names opens that day's, week's or month's own note. The list is read from the day
 * logs (`computePeriodLog`), so it follows a task being reopened, renamed or deleted,
 * and the Journal's project / vision filter, as a day's log does.
 */
import { useMemo, useState } from 'react';

import {
  asEpochMillis,
  bucketDate,
  composePeriodMarkdown,
  computePeriodLog,
  filterDayLog,
  formatDayLogTime,
  notePeriodStart,
  stepPeriod,
  type DayLogEntries,
  type IsoDate,
  type NotePeriod,
  type PeriodGroup,
} from '@prisms/core';
import { periodNoteFilename, useCommands, useDayLogsByDate, usePeriodNote, useUserSettings, type CommandContext } from '@prisms/ui';
import { periodCaption, periodGroupLabel, weekFirstDay } from '@prisms/ui/model/journal-periods';

import { dayLabel } from '../journal-dates';
import { isJournalFilterActive, toDayLogFilter, useJournalFilter } from '../journal-filter';
import { useVisionHex } from '../vision-colour';
import { useWeekFormatPref, type WeekFormat } from '../week-format';
import { NotePanel, type JournalSheet, type NoteLine, type NoteSource } from './DayJournal';
import { CompletedRow } from './JournalDayLog';
import { filterLabel } from './JournalFilterMenu';

/** How many of one day, week or month are listed before the rest folds. */
const SHOWN = 12;

export function PeriodJournalPanel({ period, start, ctx, sheet }: { period: NotePeriod; start: IsoDate; ctx: CommandContext; sheet: JournalSheet }) {
  const { entry, isLoading, isSettled } = usePeriodNote(period, start);
  const commands = useCommands(ctx);
  const logs = useDayLogsByDate();
  const weekFormat = useWeekFormatPref();
  const firstDay = weekFirstDay(weekFormat);
  const { timezone, dayResetHour, journalDayLog } = useUserSettings();
  const today = useMemo(() => bucketDate(asEpochMillis(Date.now()), dayResetHour, timezone), [dayResetHour, timezone]);
  const log = useMemo(() => computePeriodLog(logs, period, start, firstDay), [logs, period, start, firstDay]);
  const current = notePeriodStart(period, today, firstDay) === start;

  const note: NoteSource = {
    key: `${period}:${start}`,
    of: { scale: period, start },
    entry,
    isLoading,
    isSettled,
    active: log !== null,
    current,
    write: (id, content) => commands.writePeriodNote({ existingId: id, period, startsOn: start, content }),
    setTitle: (id, title) => commands.updatePeriodNote(id, { title }),
    setTags: (id, tags) => commands.updatePeriodNote(id, { tags }),
    setLocked: (id, locked) => commands.updatePeriodNote(id, { locked }),
    remove: (id) => commands.deletePeriodNote(id),
    file: (content) => ({
      name: periodNoteFilename(period, start),
      text: composePeriodMarkdown(content, log, (g) => periodGroupLabel(g, weekFormat), { timezone }),
    }),
  };
  const line: NoteLine = {
    scale: period,
    text: periodCaption(period, start, weekFormat, today),
    ask: `How is this ${period} going?`,
    before: `The ${period} before`,
    after: `The ${period} after`,
    onStep: (n) => sheet.onOpen(period, stepPeriod(period, start, n)),
    now: current ? null : { label: `This ${period}`, go: () => sheet.onOpen(period, today) },
  };
  return (
    <NotePanel note={note} commands={commands} sheet={sheet} line={line}>
      {journalDayLog && <PeriodLogSection logs={logs} period={period} start={start} weekFormat={weekFormat} timezone={timezone} ahead={start > today} ctx={ctx} onOpen={sheet.onOpen} />}
    </NotePanel>
  );
}

function PeriodLogSection({
  logs,
  period,
  start,
  weekFormat,
  timezone,
  ahead,
  ctx,
  onOpen,
}: {
  logs: ReadonlyMap<IsoDate, DayLogEntries>;
  period: NotePeriod;
  start: IsoDate;
  weekFormat: WeekFormat;
  timezone: string;
  /** The period has not begun. */
  ahead: boolean;
  ctx: CommandContext;
  onOpen: JournalSheet['onOpen'];
}) {
  const { filter } = useJournalFilter();
  const { project_id, vision_id } = toDayLogFilter(filter);
  const onlyWork = { ...filter, tag: null };
  const active = isJournalFilterActive(onlyWork);
  const label = filterLabel(onlyWork);
  const log = useMemo(() => {
    const kept = active ? new Map([...logs].flatMap(([d, l]) => { const f = filterDayLog(l, { project_id, vision_id }); return f ? [[d, f] as const] : []; })) : logs;
    return computePeriodLog(kept, period, start, weekFirstDay(weekFormat));
  }, [logs, active, project_id, vision_id, period, start, weekFormat]);

  return (
    <section className="px-dl" data-testid="periodlog" aria-label="Completed">
      <header className="px-dl-h">
        <h2>Completed</h2>
        {log && log.count > 0 && <small className="px-num" data-testid="periodlog-count">{log.count}</small>}
        {active && <small data-testid="periodlog-only">Only {label}</small>}
      </header>
      {log?.groups.map((g) => (
        <Group key={g.start} group={g} label={periodGroupLabel(g, weekFormat)} timezone={timezone} ctx={ctx} onOpen={() => onOpen(g.period, g.start)} />
      ))}
      {!log && (
        <p className="px-dl-none" data-testid="periodlog-empty">
          {active ? `Nothing completed this ${period} for ${label}.` : ahead ? `This ${period} has not begun.` : `Nothing completed this ${period}.`}
        </p>
      )}
    </section>
  );
}

function Group({ group, label, timezone, ctx, onOpen }: { group: PeriodGroup; label: string; timezone: string; ctx: CommandContext; onOpen: () => void }) {
  const commands = useCommands(ctx);
  const visionHex = useVisionHex();
  const [all, setAll] = useState(false);
  const rows = group.completed;
  // one more row is no longer than the line that would offer it
  const folds = rows.length > SHOWN + 1;
  const shown = folds && !all ? rows.slice(0, SHOWN) : rows;
  return (
    <div data-testid={`periodlog-${group.period}-${group.start}`}>
      <h3>
        <button type="button" className="px-dl-open" data-testid={`periodlog-open-${group.start}`} title={`Open the note of this ${group.period}`} onClick={onOpen}>{label}</button>
      </h3>
      <ul className="px-dl-list">
        {shown.map((c) => (
          <CompletedRow
            key={`${c.date}:${c.task_id}`}
            entry={c}
            when={group.period === 'day' ? formatDayLogTime(c.completed_at, timezone) : dayLabel(c.date)}
            hex={visionHex(c.vision?.id)}
            onReopen={() => void commands.uncheck(c.task_id)}
          />
        ))}
        {folds && (
          <li className="px-dl-more">
            <button type="button" className="px-jn-btn" data-testid={`periodlog-more-${group.start}`} aria-expanded={all} onClick={() => setAll((a) => !a)}>
              {all ? 'Show fewer' : `${rows.length - SHOWN} more`}
            </button>
          </li>
        )}
        {group.more > 0 && <li className="px-dl-more">+{group.more} more</li>}
      </ul>
    </div>
  );
}
