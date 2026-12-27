/**
 * The days along the top of the agenda. Each has a pentagon that fills as its
 * hours are planned; the month's name unfolds the whole month in place.
 */
import { memo } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeIn, LinearTransition } from 'react-native-reanimated';

import { addDays } from '@prisms/core';
import { addMonths, MONTHS, monthWeeks, weekdayLongOf, weekdayOf, weekStartOf, type DayLoad } from '@prisms/ui/model/agenda-days';
import { dayText } from '@prisms/ui/model/day-text';
import { useWeekFormatPref } from '@prisms/ui/model/week-format';

import { C } from '../theme';
import { Chip, IconBtn, Press } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Turn } from '../ui/layout';
import { Pent } from '../ui/marks';
import { Txt } from '../ui/text';

export function WeekHead({ day, today, open, onOpen, onDay, load }: { day: string; today: string; open: boolean; onOpen: (open: boolean) => void; onDay: (d: string) => void; load: (d: string) => DayLoad }) {
  const format = useWeekFormatPref();
  const weeks = open ? monthWeeks(day, format) : [Array.from({ length: 7 }, (_, i) => addDays(weekStartOf(day, format), i))];
  const month = day.slice(0, 7);
  const step = (dir: 1 | -1) => {
    haptic.tick();
    onDay(open ? addMonths(day, dir) : addDays(day, dir * 7));
  };
  return (
    <View style={s.head}>
      <View style={s.bar}>
        <Press style={s.month} onPress={() => (haptic.tick(), onOpen(!open))} accessibilityState={{ expanded: open }} accessibilityLabel={open ? 'Show one week' : 'Show the whole month'} testID="agenda-month">
          <Txt v="bodySemi">
            {MONTHS[Number(month.slice(5)) - 1]}
            {month.slice(0, 4) !== today.slice(0, 4) ? ` ${month.slice(0, 4)}` : ''}
          </Txt>
          <Turn open={open} size={16} color={C.dim} />
        </Press>
        {day !== today && <Chip label="Today" onPress={() => (haptic.tick(), onDay(today))} testID="agenda-today" />}
        <IconBtn name="chevl" label={open ? 'Previous month' : 'Previous week'} size={20} onPress={() => step(-1)} testID="agenda-prev" style={s.step} />
        <IconBtn name="chevr" label={open ? 'Next month' : 'Next week'} size={20} onPress={() => step(1)} testID="agenda-next" style={s.step} />
      </View>
      <Animated.View layout={LinearTransition.duration(220)}>
        {open && (
          <View style={s.names} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
            {weeks[0]!.map((d) => (
              <Txt key={d} v="tiny" color={C.faint} center style={s.name}>
                {weekdayOf(d).slice(0, 2)}
              </Txt>
            ))}
          </View>
        )}
        {weeks.map((days) => (
          <Animated.View key={days[0]} style={s.week} entering={open ? FadeIn.duration(200) : undefined}>
            {days.map((d) => (
              <Day key={d} date={d} named={!open} on={d === day} today={d === today} out={open && d.slice(0, 7) !== month} load={load(d)} onDay={onDay} />
            ))}
          </Animated.View>
        ))}
      </Animated.View>
    </View>
  );
}

const Day = memo(function Day({ date, named, on, today, out, load, onDay }: { date: string; named: boolean; on: boolean; today: boolean; out: boolean; load: DayLoad; onDay: (d: string) => void }) {
  const planned = load.planned > 0;
  return (
    <Press
      style={[s.day, on && s.dayOn, out && s.out]}
      dim={0.6}
      onPress={() => {
        haptic.tick();
        onDay(date);
      }}
      accessibilityState={{ selected: on }}
      accessibilityLabel={`${weekdayLongOf(date)} ${dayText(date, date)}${load.off ? ', day off' : planned ? `, ${load.planned} minutes planned` : ''}`}
      testID={`agenda-day-${date}`}
    >
      {named && (
        <Txt v="tiny" color={on ? C.dim : C.faint}>
          {weekdayOf(date).slice(0, 2)}
        </Txt>
      )}
      <Txt v="bodySemi" color={today ? C.accent : C.ink}>
        {Number(date.slice(8))}
      </Txt>
      <Pent state={load.off ? 'none' : Math.min(0.96, load.ratio)} hex={load.over ? C.red : C.accent} size={13} quiet={!planned} />
    </Press>
  );
});

const s = StyleSheet.create({
  head: { gap: 2 },
  bar: { flexDirection: 'row', alignItems: 'center', marginRight: -8 },
  month: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
  step: { width: 40 },
  names: { flexDirection: 'row', paddingTop: 2 },
  name: { flex: 1 },
  week: { flexDirection: 'row' },
  day: { flex: 1, alignItems: 'center', gap: 2.5, paddingTop: 6, paddingBottom: 8, borderRadius: 14 },
  dayOn: { backgroundColor: C.surface, boxShadow: '0px 1px 2px rgba(16,24,40,0.05), 0px 1px 6px rgba(16,24,40,0.06)' },
  out: { opacity: 0.35 },
});
