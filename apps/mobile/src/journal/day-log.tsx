/** What really happened on a day, worked out from the clock and the check-offs. Nothing here is written by hand. */
import { StyleSheet, View } from 'react-native';

import { filterDayLog, isDayLogEmpty, type DayLogEntries, type DayLogRef, type IsoDate } from '@prisms/core';
import { useDayLog, useFactContext } from '@prisms/ui';
import { useClockFormatPref } from '@prisms/ui/model/clock-format';
import { hm } from '@prisms/ui/model/habit-board';
import { toDayLogFilter, useJournalFilter } from '@prisms/ui/model/journal-filter';
import { useVisionHex } from '@prisms/ui/model/vision-colour';

import { openTask } from '../tasks/sheet';
import { openTimeLog } from '../tasks/time-log';
import { C, hexOf } from '../theme';
import { shortClock, spanText } from '../today/time';
import { Press } from '../ui/controls';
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
});
