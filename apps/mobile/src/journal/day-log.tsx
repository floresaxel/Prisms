/**
 * What really happened on a day, worked out from the clock and the check-offs, and what
 * was finished in a week, a month or a quarter. Nothing here is written by hand.
 */
import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import { computePeriodLog, filterDayLog, isDayLogEmpty, type DayLogEntries, type DayLogRef, type IsoDate, type NotePeriod, type PeriodGroup } from '@prisms/core';
import { useDayLog, useDayLogsByDate, useFactContext, useUserSettings } from '@prisms/ui';
import { daySpanText } from '@prisms/ui/model/agenda-days';
import { useClockFormatPref } from '@prisms/ui/model/clock-format';
import { hm } from '@prisms/ui/model/habit-board';
import { toDayLogFilter, useJournalFilter } from '@prisms/ui/model/journal-filter';
import { periodGroupLabel, weekFirstDay } from '@prisms/ui/model/journal-periods';
import { useVisionHex } from '@prisms/ui/model/vision-colour';
import { useWeekFormatPref } from '@prisms/ui/model/week-format';

import { push } from '../nav';
import { openTask } from '../tasks/sheet';
import { openTimeLog } from '../tasks/time-log';
import { C, hexOf } from '../theme';
import { shortClock, spanText } from '../today/time';
import { Press } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Ic, type IconName } from '../ui/icon';
import { SectionHead } from '../ui/layout';
import { Pent } from '../ui/marks';
import { Txt } from '../ui/text';

export function DayLog({ date }: { date: IsoDate }) {
  const log = useDayLog(date);
  const { filter } = useJournalFilter();
  const shown = filterDayLog(log, toDayLogFilter(filter));
  if (!shown || isDayLogEmpty(shown)) return null;
  return <Lists log={shown} />;
}

function Lists({ log }: { log: DayLogEntries }) {
  const { timezone } = useFactContext();
  const format = useClockFormatPref();
  const hexOfVision = useVisionHex();
  const at = (iso: string) => shortClock(Date.parse(iso), timezone, format);
  const span = (from: string, to: string) => spanText(Date.parse(from), Date.parse(to), timezone, format);
  const hex = (v: DayLogRef | null) => hexOf(hexOfVision(v?.id ?? null), C.faint);
  const more = (n: number | undefined) =>
    n ? (
      <Txt v="small" color={C.faint} style={s.more}>
        and {n} more
      </Txt>
    ) : null;
  const { scheduled, clocked, completed, breaks = [], truncated } = log;
  return (
    <View style={s.lists} testID="day-log">
      {clocked.length > 0 && (
        <View>
          <SectionHead title="Clocked" count={hm(log.clocked_minutes)} testID="log-clocked" />
          {clocked.map((e) => (
            <Row
              key={e.entry_id}
              time={e.ended_at === null ? `${at(e.started_at)} –` : span(e.started_at, e.ended_at)}
              title={e.title}
              side={e.minutes === null ? 'now' : hm(e.minutes)}
              mark={<Pent state={0.5} hex={hex(e.vision)} size={15} />}
              onPress={() => openTimeLog(e.task_id)}
            />
          ))}
          {more(truncated?.clocked)}
        </View>
      )}
      {completed.length > 0 && (
        <View>
          <SectionHead title="Done" count={completed.length} testID="log-done" />
          {completed.map((c) => (
            <Row key={c.task_id} time={at(c.completed_at)} title={c.title} side={c.disposition === 'obsolete' ? 'dropped' : undefined} mark={<Pent state={1} hex={hex(c.vision)} size={15} />} onPress={() => openTask(c.task_id)} />
          ))}
          {more(truncated?.completed)}
        </View>
      )}
      {scheduled.length > 0 && (
        <View>
          <SectionHead title="Planned" count={scheduled.length} testID="log-planned" />
          {scheduled.map((b) => (
            <Row
              key={b.block_id}
              time={b.all_day ? 'All day' : span(b.starts_at, b.ends_at)}
              title={b.title}
              done={b.done}
              mark={b.task_id === null ? <Glyph name={b.blocks_others ? 'lock' : 'cal'} /> : <Pent state={b.done ? 1 : 0} hex={hex(b.vision)} size={15} />}
              onPress={b.task_id === null ? undefined : () => openTask(b.task_id!)}
            />
          ))}
          {more(truncated?.scheduled)}
        </View>
      )}
      {breaks.length > 0 && (
        <View>
          <SectionHead title="Breaks" count={hm(breaks.reduce((n, b) => n + b.minutes, 0))} />
          {breaks.map((b) => (
            <Row key={b.break_id} time={span(b.started_at, b.ended_at)} title={b.minutes > b.planned_minutes ? `${hm(b.minutes - b.planned_minutes)} longer than planned` : 'Break'} side={hm(b.minutes)} mark={<Glyph name="coffee" />} />
          ))}
        </View>
      )}
    </View>
  );
}

/** How many of one day, week or month are listed before the rest folds: a quarter can hold hundreds. */
const SHOWN = 12;

/**
 * What was finished in a week (by day), a month (by week) or a quarter (by month), and
 * nothing of the clock. Each of those names opens its own note.
 */
export function PeriodLog({ period, start }: { period: NotePeriod; start: IsoDate }) {
  const logs = useDayLogsByDate();
  const { journalDayLog } = useUserSettings();
  const { filter } = useJournalFilter();
  const { project_id, vision_id } = toDayLogFilter(filter);
  const format = useWeekFormatPref();
  const log = useMemo(() => {
    const kept = new Map([...logs].flatMap(([d, l]) => { const f = filterDayLog(l, { project_id, vision_id }); return f ? [[d, f] as const] : []; }));
    return computePeriodLog(kept, period, start, weekFirstDay(format));
  }, [logs, project_id, vision_id, period, start, format]);
  if (!journalDayLog) return null;
  if (!log) {
    return (
      <Txt v="small" color={C.faint} testID="period-log-empty">
        {project_id !== null || vision_id !== null ? `Nothing done in this ${period} that the journal is filtered to.` : `Nothing done in this ${period}.`}
      </Txt>
    );
  }
  return (
    <View style={s.groups} testID="period-log">
      <SectionHead title="Done" count={log.count} testID="period-done" />
      {log.groups.map((g) => (
        <Group key={g.start} group={g} label={periodGroupLabel(g, format)} />
      ))}
    </View>
  );
}

function Group({ group, label }: { group: PeriodGroup; label: string }) {
  const { timezone } = useFactContext();
  const format = useClockFormatPref();
  const hexOfVision = useVisionHex();
  const [all, setAll] = useState(false);
  const rows = group.completed;
  // one more row is no longer than the line that would offer it
  const folds = rows.length > SHOWN + 1;
  return (
    <View>
      <Press style={s.group} onPress={() => push('day', { date: group.start, scale: group.period })} accessibilityLabel={`${label}. Open its note`} testID={`period-open-${group.start}`}>
        <Txt v="bodyMedium" style={s.shrink} numberOfLines={1}>
          {label}
        </Txt>
        <Ic name="chevr" size={15} color={C.faint} weight={2.2} />
      </Press>
      {(folds && !all ? rows.slice(0, SHOWN) : rows).map((c) => (
        <Row
          key={`${c.date}:${c.task_id}`}
          time={group.period === 'day' ? shortClock(Date.parse(c.completed_at), timezone, format) : daySpanText(c.date, c.date)}
          title={c.title}
          side={c.disposition === 'obsolete' ? 'dropped' : undefined}
          mark={<Pent state={1} hex={hexOf(hexOfVision(c.vision?.id ?? null), C.faint)} size={15} />}
          onPress={() => openTask(c.task_id)}
        />
      ))}
      {folds && (
        <Press style={s.fold} onPress={() => (haptic.tick(), setAll((a) => !a))} accessibilityState={{ expanded: all }} testID={`period-more-${group.start}`}>
          <Txt v="smallMedium" color={C.accent}>
            {all ? 'Show fewer' : `${rows.length - SHOWN} more`}
          </Txt>
        </Press>
      )}
      {group.more > 0 && (
        <Txt v="small" color={C.faint} style={s.more}>
          and {group.more} more
        </Txt>
      )}
    </View>
  );
}

const Glyph = ({ name }: { name: IconName }) => <Ic name={name} size={15} color={C.dim} weight={2} />;

function Row({ time, title, side, mark, done = false, onPress }: { time: string; title: string; side?: string; mark: React.ReactNode; done?: boolean; onPress?: () => void }) {
  return (
    <Press style={s.row} dim={onPress ? 0.6 : 1} onPress={onPress} accessibilityLabel={`${title}, ${time}`}>
      <Txt v="small" color={C.faint} style={s.time} numberOfLines={2}>
        {time}
      </Txt>
      {mark}
      <Txt v="body" style={s.grow} numberOfLines={2} color={done ? C.dim : C.ink}>
        {title}
      </Txt>
      {side !== undefined && <Txt v="small">{side}</Txt>}
    </Press>
  );
}

const s = StyleSheet.create({
  grow: { flex: 1 },
  lists: { gap: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingVertical: 6 },
  time: { width: 104 },
  more: { paddingVertical: 8 },
  groups: { gap: 10 },
  group: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 40 },
  shrink: { flexShrink: 1 },
  fold: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
});
