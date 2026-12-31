/** The agenda: a day on the clock, the days around it above, and what still needs an hour. */
import { useCallback, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type { AgendaBlock } from '@prisms/ui';
import { fmtDuration } from '@prisms/ui/model/agenda-days';

import { useCmd } from '../lib/app';
import { useBack } from '../lib/back';
import { attempt } from '../tasks/parts';
import { openTimeLog } from '../tasks/time-log';
import { C, GUTTER } from '../theme';
import { Btn, Chip } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Ic } from '../ui/icon';
import { ChipStrip } from '../ui/strip';
import { Txt } from '../ui/text';
import { blockHex, useAgendaDays, type AgendaDays } from './agenda-data';
import { openBlock } from './block';
import { openFocus } from './focus';
import { openSlot } from './slot';
import { Timeline } from './timeline';
import { WeekHead } from './week';

export function AgendaPage() {
  const days = useAgendaDays();
  /** Null follows today, so the page is on the right day after midnight too. */
  const [picked, setPicked] = useState<string | null>(null);
  const [month, setMonth] = useState(false);
  useBack(month, useCallback(() => setMonth(false), []));
  const day = picked ?? days.today;
  const pick = useCallback(
    (d: string) => {
      setPicked(d === days.today ? null : d);
      setMonth((open) => (open && d.slice(0, 7) !== day.slice(0, 7) ? open : false));
    },
    [days.today, day],
  );
  const open = useCallback((b: AgendaBlock) => openBlock(b.id), []);
  return (
    <View style={s.page} testID="agenda">
      <View style={s.head}>
        <WeekHead day={day} today={days.today} open={month} onOpen={setMonth} onDay={pick} load={days.load} />
        <Summary days={days} day={day} />
      </View>
      <Timeline days={days} date={day} onSlot={(minute) => openSlot({ date: day, minute })} onBlock={open} onEntry={openTimeLog} />
    </View>
  );
}

/** How full the day is, what is on it without an hour, and the list still to place. */
function Summary({ days, day }: { days: AgendaDays; day: string }) {
  const commands = useCmd();
  const load = days.load(day);
  const allDay = days.allDay(day);
  const offers = days.timed(day).filter((b) => b.status === 'suggested');
  const waiting = days.agenda.todo.length;
  const over = load.planned - load.cap;
  const said = load.off ? (load.planned > 0 ? `${fmtDuration(load.planned)} on a day off` : 'A day off') : over > 0 ? `${fmtDuration(over)} too much` : load.planned > 0 ? `${fmtDuration(load.planned)} of ${fmtDuration(load.cap)}` : `${fmtDuration(load.cap)} free`;
  return (
    <View style={s.summary}>
      <View style={s.line}>
        <Txt v="small" color={over > 0 && !load.off ? C.red : C.dim} style={s.grow} numberOfLines={1} testID="agenda-load">
          {said}
        </Txt>
        <Chip label="Focus" icon="target" onPress={() => openFocus({ date: day })} testID="agenda-focus" />
        <Chip label={waiting > 0 ? `To plan ${waiting}` : 'Plan something'} icon="inbox" onPress={() => openSlot({ date: day })} testID="agenda-todo" />
      </View>
      {allDay.length > 0 && (
        <ChipStrip>
          {allDay.map((b) => (
            <Chip key={b.id} label={b.title} lead={<View style={[s.dot, { backgroundColor: blockHex(days.tree, b) ?? C.faint }]} />} onPress={() => openBlock(b.id)} testID={`allday-${b.id}`} />
          ))}
        </ChipStrip>
      )}
      {offers.length > 0 && (
        <View style={s.offers} testID="agenda-suggested">
          <Ic name="wand" size={17} color={C.accent} weight={2} />
          <Txt v="smallMedium" color={C.accentPress} style={s.grow}>
            {offers.length === 1 ? '1 suggestion' : `${offers.length} suggestions`}
          </Txt>
          <Btn
            title="No"
            small
            kind="plain"
            onPress={() => {
              haptic.tick();
              void attempt(async () => {
                for (const b of offers) await commands.rejectSuggestion(b.id);
              });
            }}
            testID="suggested-none"
          />
          <Btn
            title={offers.length === 1 ? 'Take it' : 'Take them'}
            small
            kind="primary"
            onPress={() => {
              haptic.done();
              void attempt(async () => {
                for (const b of offers) await commands.acceptSuggestion(b.id);
              });
            }}
            testID="suggested-all"
          />
        </View>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  page: { flex: 1 },
  grow: { flex: 1 },
  head: { paddingHorizontal: GUTTER },
  summary: { gap: 6, paddingTop: 6, paddingBottom: 8 },
  line: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 36 },
  dot: { width: 9, height: 9, borderRadius: 5 },
  offers: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 13, paddingRight: 6, minHeight: 46, borderRadius: 14, backgroundColor: C.blueBg },
});
