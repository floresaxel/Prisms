/**
 * Giving something its hour. The first free slots of the coming days are one
 * tap away; any other moment is a day and a time under them.
 */
import { useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View, type LayoutChangeEvent } from 'react-native';

import { addDays, expandWindows, type Instant, type Node } from '@prisms/core';
import { DEFAULT_DRAG_MINUTES, useAgenda, type AgendaBlock } from '@prisms/ui';
import { dayBounds, firstFreeStart } from '@prisms/ui/model/agenda-days';
import { fitProblems, overlapping } from '@prisms/ui/model/agenda-fit';
import { useSnapPref } from '@prisms/ui/model/agenda-snap';
import { useClockFormatPref } from '@prisms/ui/model/clock-format';
import { hm } from '@prisms/ui/model/habit-board';
import { clockTimeOf } from '@prisms/ui/model/time-log-edit';
import { lower, tr } from '@prisms/ui/model/terms';

import { useCmd } from '../lib/app';
import { askToNotifyOnce } from '../lib/notify';
import { attempt, dayWord, useTaskFacts } from '../tasks/parts';
import { C } from '../theme';
import { Btn, Chip } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Card, FactRow } from '../ui/layout';
import { openSheet, Sheet, SheetHead, SheetScroll, showToast, useSheet, type SheetHandle } from '../ui/overlay';
import { DateSheet, DurationSheet, TimeWheels } from '../ui/pickers';
import { Txt } from '../ui/text';
import { dateOf, instantAt, shortClock } from './time';

interface ScheduleSpec {
  /** What to place. Left out for blocked time, which is only ever moved. */
  task?: Node;
  /** Set to move this block instead of placing another. */
  block?: AgendaBlock;
  /** Start on this day. */
  date?: string;
}

export const openSchedule = (spec: ScheduleSpec): void => {
  openSheet((p) => <ScheduleSheet {...p} {...spec} />);
};

function ScheduleSheet({ task, block, date, ...p }: SheetHandle & ScheduleSpec) {
  return (
    <Sheet {...p} label="When" testID="schedule-sheet">
      <Body task={task} block={block} date={date} />
    </Sheet>
  );
}

const MIN = 60_000;
/** What stays in view before the chosen day: the end of the one before it. */
const STRIP_BEFORE = 84;

function Body({ task, block, date }: ScheduleSpec) {
  const { close } = useSheet();
  const commands = useCmd();
  const { now, facts, today: dayNow } = useTaskFacts();
  const agenda = useAgenda(now);
  const snap = useSnapPref();
  const format = useClockFormatPref();
  const tz = facts.timezone;
  // the agenda's days run midnight to midnight, whatever hour the "day" resets at
  const today = dateOf(now, tz);

  const timed = useMemo(() => agenda.blocks.filter((b) => !b.allDay && b.id !== block?.id), [agenda.blocks, block]);
  const name = block?.title ?? task?.title ?? '';
  const own = task?.estimate_minutes ?? DEFAULT_DRAG_MINUTES;
  const length = block && !block.allDay ? Math.round((block.endsAt - block.startsAt) / MIN) : own;
  const [minutes, setMinutes] = useState(Math.min(length, 12 * 60));

  /** The first free moment of each of the coming days, three at most. */
  const slots = useMemo(() => {
    const out: { date: string; at: number }[] = [];
    for (let i = 0; i < 7 && out.length < 3; i++) {
      const d = addDays(today, i);
      const at = firstFreeStart(d, minutes, timed, agenda.input.windows, tz, { snapMin: snap, ...(i === 0 ? { from: now } : {}) });
      if (at !== null) out.push({ date: d, at });
    }
    return out;
  }, [today, minutes, timed, agenda.input.windows, tz, snap, now]);

  const start = useMemo(() => {
    // one that has passed is moved to come again: it opens at the first free time
    const passed = block !== undefined && block.endsAt <= now;
    if (block && !block.allDay && !passed) return { date: dateOf(block.startsAt, tz), time: clockTimeOf(block.startsAt, tz) };
    if (block && !passed) date = dateOf(block.startsAt, tz);
    const slot = (date && slots.find((x) => x.date === date)) || (date ? null : slots[0]);
    if (slot) return { date: slot.date, time: clockTimeOf(slot.at, tz) };
    const soon = Math.ceil((now + 5 * MIN) / (15 * MIN)) * 15 * MIN;
    return { date: date ?? today, time: clockTimeOf(soon, tz) };
    // where it opens; after that the choice is yours
  }, []);
  const [day, setDay] = useState(start.date);
  const [time, setTime] = useState(start.time);

  const at = instantAt(day, time, tz);
  const span = { start: at, end: (at + minutes * MIN) as Instant };
  const clash = timed.filter((b) => b.status === 'committed' && overlapping(span, { start: b.startsAt, end: b.endsAt }));
  const bounds = dayBounds(day, tz);
  const hours = expandWindows(agenda.input.windows, tz, { from: bounds.start as Instant, to: bounds.end as Instant });
  const outside = fitProblems(span, [], hours).includes('outside-hours');
  /** It is there already: nothing to move yet. */
  const same = block !== undefined && !block.allDay && at === block.startsAt && minutes === length;
  const note = same ? null : clash.length > 0 ? `At the same time as ${clash[0]!.title}${clash.length > 1 ? ` and ${clash.length - 1} more` : ''}.` : outside ? 'Outside the hours you work.' : span.end < now ? 'That time has passed.' : null;

  const place = () => {
    haptic.bump();
    close();
    if (same) return;
    const [startsAt, endsAt] = [new Date(span.start).toISOString(), new Date(span.end).toISOString()];
    void attempt(() => (block ? commands.moveBlock(block.id, startsAt, endsAt, false) : commands.createBlock({ taskId: task!.id, startsAt, endsAt }))).then((ok) => {
      if (!ok) return;
      void askToNotifyOnce();
      showToast({ text: `${name}: ${dayWord(day, dayNow)}, ${shortClock(span.start, tz, format)}`, icon: 'cal', tone: 'good' });
    });
  };

  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i));
  const said = dayWord(day, today);
  // the days are a strip you scroll: it opens where the chosen one can be seen
  const strip = useRef<ScrollView>(null);
  const show = (e: LayoutChangeEvent) => strip.current?.scrollTo({ x: Math.max(0, e.nativeEvent.layout.x - STRIP_BEFORE), animated: false });
  return (
    <>
      <SheetHead title={block ? 'Move it' : 'When will you do it?'} />
      <SheetScroll>
        <Txt v="bodyMedium" numberOfLines={2}>
          {name}
        </Txt>
        {slots.length > 0 && (
          <View style={s.group}>
            <Txt v="section">First free time</Txt>
            <View style={s.chips}>
              {slots.map((slot) => {
                const t = clockTimeOf(slot.at, tz);
                return (
                  <Chip
                    key={slot.date}
                    label={`${dayWord(slot.date, today)} ${shortClock(slot.at, tz, format)}`}
                    on={day === slot.date && time === t}
                    onPress={() => {
                      haptic.tick();
                      setDay(slot.date);
                      setTime(t);
                    }}
                    testID={`slot-${slot.date}`}
                  />
                );
              })}
            </View>
          </View>
        )}
        <View style={s.group}>
          <Txt v="section">Or choose</Txt>
          <ScrollView ref={strip} horizontal alwaysBounceHorizontal={false} showsHorizontalScrollIndicator={false} style={s.bleed} contentContainerStyle={s.strip}>
            {days.map((d) => (
              <View key={d} onLayout={d === start.date ? show : undefined}>
                <Chip label={dayWord(d, today)} on={d === day} onPress={() => (haptic.tick(), setDay(d))} testID={`when-${d}`} />
              </View>
            ))}
            <View onLayout={days.includes(start.date) ? undefined : show}>
              <Chip
                label={days.includes(day) ? 'Later' : said}
                icon="cal"
                on={!days.includes(day)}
                onPress={() => openSheet((p) => <DateSheet {...p} title="Which day?" value={day} today={today} min={today} onPick={(d) => d && setDay(d)} />)}
                testID="when-other"
              />
            </View>
          </ScrollView>
        </View>
        <Card style={s.card}>
          <TimeWheels value={time} onChange={setTime} format={format} />
          <FactRow
            label="Takes"
            value={hm(minutes)}
            last
            onPress={() => openSheet((p) => <DurationSheet {...p} title="How long it takes" minutes={minutes} max={12 * 60} onPick={(m) => m && setMinutes(m)} />)}
            testID="schedule-length"
          />
        </Card>
        {note && (
          <Txt v="small" color="#8a4b05" center testID="schedule-note">
            {note}
          </Txt>
        )}
        <Btn title={`${same ? 'Keep' : block ? 'Move to' : 'Plan for'} ${said === 'Today' || said === 'Tomorrow' ? lower(said) : said}, ${shortClock(span.start, tz, format)}`} kind="primary" onPress={place} testID="schedule-place" />
        {block && (
          <Btn
            title={tr('Take it off the agenda')}
            kind="plain"
            onPress={() => {
              close();
              void attempt(() => commands.deleteBlock(block.id));
            }}
            testID="schedule-remove"
          />
        )}
      </SheetScroll>
    </>
  );
}

const s = StyleSheet.create({
  group: { gap: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  bleed: { marginHorizontal: -20 },
  strip: { gap: 8, paddingHorizontal: 20 },
  card: { paddingBottom: 2, backgroundColor: C.surface },
});
