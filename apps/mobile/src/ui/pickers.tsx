/**
 * Picking a day, a time, a length, or one thing out of a list. Each is a sheet:
 * the likely answers one tap away, the full range right under them.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FlatList, StyleSheet, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';

import { addDays } from '@prisms/core';
import { addMonths, isWeekend, MONTHS, monthWeeks, weekdayLabels, weekdayOf } from '@prisms/ui/model/agenda-days';
import { formatClock, useClockFormatPref, type ClockFormat } from '@prisms/ui/model/clock-format';
import { hm } from '@prisms/ui/model/habit-board';
import { useWeekFormatPref } from '@prisms/ui/model/week-format';

import { C, F, GUTTER, R } from '../theme';
import { Btn, Chip, IconBtn, Press, Touch } from './controls';
import { haptic } from './haptics';
import { Ic, type IconName } from './icon';
import { Card } from './layout';
import { openSheet, Sheet, SheetHead, SheetScroll, useSheet, type SheetHandle } from './overlay';
import { Txt } from './text';

// ── a month ──────────────────────────────────────────────────────────────────

/** One month of days. `mark` puts a dot under a day (something is there). */
export function MonthGrid({
  value,
  today,
  onPick,
  mark,
  min,
  max,
}: {
  value: string | null;
  today: string;
  onPick: (date: string) => void;
  mark?: (date: string) => string | null;
  /** The first day that can be picked. */
  min?: string;
  /** The last one. */
  max?: string;
}) {
  const [month, setMonth] = useState(() => (value ?? today).slice(0, 7));
  const week = useWeekFormatPref();
  const weeks = useMemo(() => monthWeeks(`${month}-01`, week), [month, week]);
  const [y, m] = month.split('-').map(Number) as [number, number];
  return (
    <View>
      <View style={s.monthHead}>
        <Txt v="h2" style={s.grow}>
          {MONTHS[m - 1]} {y}
        </Txt>
        <IconBtn name="chevl" label="Previous month" onPress={() => setMonth(addMonths(`${month}-01`, -1).slice(0, 7))} testID="month-prev" />
        <IconBtn name="chevr" label="Next month" onPress={() => setMonth(addMonths(`${month}-01`, 1).slice(0, 7))} testID="month-next" />
      </View>
      <View style={s.week}>
        {weekdayLabels(week).map((d) => (
          <Txt key={d} v="tiny" center style={s.grow}>
            {d.slice(0, 2)}
          </Txt>
        ))}
      </View>
      {weeks.map((days) => (
        <View key={days[0]} style={s.week}>
          {days.map((d) => {
            const on = d === value;
            const outside = d.slice(0, 7) !== month;
            const off = (min !== undefined && d < min) || (max !== undefined && d > max);
            const dot = mark?.(d) ?? null;
            return (
              <Touch
                key={d}
                disabled={off}
                onPress={() => (haptic.tick(), onPick(d))}
                style={s.day}
                testID={`day-${d}`}
                accessibilityRole="button"
                accessibilityLabel={d}
                accessibilityState={{ selected: on }}
              >
                <View style={[s.dayDot, on && { backgroundColor: C.accent }, !on && d === today && { backgroundColor: C.blueBg }]}>
                  <Txt v="bodyMedium" color={on ? '#fff' : d === today ? C.accent : outside || off ? C.focus : isWeekend(d) ? C.dim : C.ink}>
                    {Number(d.slice(8))}
                  </Txt>
                </View>
                {dot && <View style={[s.mark, { backgroundColor: dot }]} />}
              </Touch>
            );
          })}
        </View>
      ))}
    </View>
  );
}

/** Pick a day (or none). */
export function DateSheet({
  title,
  value,
  today,
  onPick,
  none,
  min,
  max,
  extra,
  ...p
}: SheetHandle & {
  title: string;
  value: string | null;
  today: string;
  onPick: (date: string | null) => void;
  /** The label of "no date"; left out when a day is needed. */
  none?: string;
  min?: string;
  /** The last day that can be picked: today, for something that already happened. */
  max?: string;
  extra?: ReactNode;
}) {
  return (
    <Sheet {...p} label={title} testID="date-sheet">
      <DateBody title={title} value={value} today={today} onPick={onPick} none={none} min={min} max={max} extra={extra} />
    </Sheet>
  );
}

/** The days people mean when they don't say a date. */
export function quickDays(today: string): { label: string; date: string }[] {
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
  const saturday = addDays(today, (6 - dow + 7) % 7);
  const monday = addDays(today, ((8 - dow) % 7) || 7);
  const out = [
    { label: 'Today', date: today },
    { label: 'Tomorrow', date: addDays(today, 1) },
  ];
  if (saturday > addDays(today, 1)) out.push({ label: 'Saturday', date: saturday });
  if (monday > addDays(today, 1)) out.push({ label: `Next ${weekdayOf(monday)}`, date: monday });
  return out;
}

/** The same, looking back: for a day that has been. */
export const pastDays = (today: string): { label: string; date: string }[] => [
  { label: 'Today', date: today },
  { label: 'Yesterday', date: addDays(today, -1) },
  { label: 'A week ago', date: addDays(today, -7) },
  { label: 'A month ago', date: addDays(today, -30) },
];

function DateBody({ title, value, today, onPick, none, min, max, extra }: { title: string; value: string | null; today: string; onPick: (d: string | null) => void; none?: string; min?: string; max?: string; extra?: ReactNode }) {
  const { close } = useSheet();
  const pick = (d: string | null) => {
    onPick(d);
    close();
  };
  return (
    <>
      <SheetHead title={title} />
      <SheetScroll>
        <View style={s.chips}>
          {(max !== undefined && max <= today ? pastDays(today) : quickDays(today))
            .filter((q) => (min === undefined || q.date >= min) && (max === undefined || q.date <= max))
            .map((q) => (
              <Chip key={q.label} label={q.label} on={q.date === value} onPress={() => pick(q.date)} testID={`quick-${q.label.toLowerCase().replace(/\W+/g, '-')}`} />
            ))}
          {none !== undefined && <Chip label={none} on={value === null} onPress={() => pick(null)} testID="quick-none" />}
        </View>
        {extra}
        <Card>
          <MonthGrid value={value} today={today} onPick={pick} min={min} max={max} />
        </Card>
      </SheetScroll>
    </>
  );
}

// ── a wheel ──────────────────────────────────────────────────────────────────

const ITEM = 44;
const SEEN = 5;

/** A column that spins and stops on a value. */
export function Wheel({ items, index, onIndex, label, testID, width = 74 }: { items: readonly string[]; index: number; onIndex: (i: number) => void; label: string; testID?: string; width?: number }) {
  const list = useRef<FlatList<string>>(null);
  const settled = useRef(index);
  useEffect(() => {
    if (settled.current === index) return;
    settled.current = index;
    list.current?.scrollToOffset({ offset: index * ITEM, animated: true });
  }, [index]);
  const settle = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const i = Math.min(items.length - 1, Math.max(0, Math.round(e.nativeEvent.contentOffset.y / ITEM)));
    if (i === settled.current) return;
    settled.current = i;
    haptic.tick();
    onIndex(i);
  };
  return (
    <View style={{ height: ITEM * SEEN, width }} accessibilityLabel={`${label}: ${items[index]}`} testID={testID}>
      <View style={s.wheelBand} />
      <FlatList
        ref={list}
        data={items as string[]}
        keyExtractor={(v, i) => `${i}-${v}`}
        getItemLayout={(_, i) => ({ length: ITEM, offset: ITEM * i, index: i })}
        initialScrollIndex={index}
        contentContainerStyle={{ paddingVertical: ITEM * ((SEEN - 1) / 2) }}
        showsVerticalScrollIndicator={false}
        snapToInterval={ITEM}
        decelerationRate="fast"
        nestedScrollEnabled
        onMomentumScrollEnd={settle}
        onScrollEndDrag={(e) => {
          // let go without a flick: no momentum event follows
          if (Math.abs(e.nativeEvent.velocity?.y ?? 0) < 0.05) settle(e);
        }}
        renderItem={({ item, index: i }) => (
          <Touch style={s.wheelItem} onPress={() => list.current?.scrollToOffset({ offset: i * ITEM, animated: true })}>
            <Txt v="h2" color={i === index ? C.ink : C.faint}>
              {item}
            </Txt>
          </Touch>
        )}
      />
    </View>
  );
}

const pad = (n: number) => String(n).padStart(2, '0');
const STEP = 5;

/** Wheels for a wall-clock time, `HH:MM`, in five-minute steps. */
export function TimeWheels({ value, onChange, format }: { value: string; onChange: (hhmm: string) => void; format: ClockFormat }) {
  const [h, m] = value.split(':').map(Number) as [number, number];
  const twelve = format === '12h';
  const hours = useMemo(() => (twelve ? ['12', ...Array.from({ length: 11 }, (_, i) => String(i + 1))] : Array.from({ length: 24 }, (_, i) => pad(i))), [twelve]);
  const minutes = useMemo(() => Array.from({ length: 60 / STEP }, (_, i) => pad(i * STEP)), []);
  const mi = Math.min(minutes.length - 1, Math.round(m / STEP));
  const set = (hour: number, minute: number) => onChange(`${pad(hour)}:${pad(minute)}`);
  return (
    <View style={s.wheels}>
      <Wheel key={twelve ? 'h12' : 'h24'} items={hours} index={twelve ? h % 12 : h} label="Hour" testID="wheel-hour" onIndex={(i) => set(twelve ? i + (h >= 12 ? 12 : 0) : i, mi * STEP)} />
      <Txt v="h1" color={C.faint}>
        :
      </Txt>
      <Wheel items={minutes} index={mi} label="Minute" testID="wheel-minute" onIndex={(i) => set(h, i * STEP)} />
      {twelve && <Wheel items={['AM', 'PM']} index={h >= 12 ? 1 : 0} label="Half of the day" testID="wheel-half" onIndex={(i) => set((h % 12) + i * 12, mi * STEP)} />}
    </View>
  );
}

export function TimeSheet({ title, value, onPick, hint, ...p }: SheetHandle & { title: string; value: string; onPick: (hhmm: string) => void; hint?: (hhmm: string) => string | null }) {
  const format = useClockFormatPref();
  const [at, setAt] = useState(value);
  return (
    <Sheet {...p} label={title} testID="time-sheet">
      <SheetHead title={title} />
      <View style={s.pad}>
        <Card>
          <TimeWheels value={at} onChange={setAt} format={format} />
        </Card>
        {hint && (
          <Txt v="small" center>
            {hint(at) ?? ' '}
          </Txt>
        )}
        <SetButton label={`Set ${formatClock(at, format)}`} onPress={() => onPick(at)} />
      </View>
    </Sheet>
  );
}

function SetButton({ label, onPress }: { label: string; onPress: () => void }) {
  const { close } = useSheet();
  return (
    <Btn
      title={label}
      kind="primary"
      testID="picker-set"
      onPress={() => {
        onPress();
        close();
      }}
    />
  );
}

// ── a length ─────────────────────────────────────────────────────────────────

export const LENGTHS: readonly number[] = [5, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240];
/** What a whole project may take. */
export const PROJECT_LENGTHS: readonly number[] = [2, 5, 10, 15, 20, 30, 40, 60, 80, 120].map((h) => h * 60);

export function DurationSheet({
  title,
  minutes,
  onPick,
  none,
  max = 24 * 60,
  choices = LENGTHS,
  ...p
}: SheetHandle & { title: string; minutes: number | null; onPick: (min: number | null) => void; none?: string; max?: number; choices?: readonly number[] }) {
  return (
    <Sheet {...p} label={title} testID="duration-sheet">
      <DurationBody title={title} minutes={minutes} onPick={onPick} none={none} max={Math.max(max, minutes ?? 0)} choices={choices} />
    </Sheet>
  );
}

function DurationBody({ title, minutes, onPick, none, max, choices }: { title: string; minutes: number | null; onPick: (m: number | null) => void; none?: string; max: number; choices: readonly number[] }) {
  const { close } = useSheet();
  const [value, setValue] = useState(minutes ?? (choices === LENGTHS ? 30 : 600));
  const hours = useMemo(() => Array.from({ length: Math.floor(max / 60) + 1 }, (_, i) => `${i} h`), [max]);
  const mins = useMemo(() => Array.from({ length: 12 }, (_, i) => `${i * 5} min`), []);
  const pick = (m: number | null) => {
    onPick(m);
    close();
  };
  const h = Math.floor(value / 60);
  const mi = Math.round((value % 60) / 5) % 12;
  return (
    <>
      <SheetHead title={title} />
      <SheetScroll>
        <View style={s.chips}>
          {choices.filter((m) => m <= max).map((m) => (
            <Chip key={m} label={hm(m)} on={m === minutes} onPress={() => pick(m)} testID={`length-${m}`} />
          ))}
          {none !== undefined && <Chip label={none} on={minutes === null} onPress={() => pick(null)} testID="length-none" />}
        </View>
        <Card>
          <View style={s.wheels}>
            <Wheel items={hours} index={Math.min(hours.length - 1, h)} label="Hours" width={90} testID="wheel-hours" onIndex={(i) => setValue(i * 60 + mi * 5)} />
            <Wheel items={mins} index={mi} label="Minutes" width={104} testID="wheel-minutes" onIndex={(i) => setValue(h * 60 + i * 5)} />
          </View>
        </Card>
        <Btn title={`Set ${hm(Math.max(5, value))}`} kind="primary" testID="picker-set" onPress={() => pick(Math.max(5, value))} />
      </SheetScroll>
    </>
  );
}

// ── one of a list ────────────────────────────────────────────────────────────

export interface Choice<V> {
  value: V;
  label: string;
  hint?: string;
  icon?: IconName;
  lead?: ReactNode;
  danger?: boolean;
  disabled?: boolean;
}

/** A short list of things to pick or do. */
export function ChoiceSheet<V>({ title, text, options, value, onPick, testID, ...p }: SheetHandle & { title: string; text?: string; options: readonly Choice<V>[]; value?: V; onPick: (v: V) => void; testID?: string }) {
  return (
    <Sheet {...p} label={title} testID={testID ?? 'choice-sheet'}>
      <SheetHead title={title} />
      <SheetScroll>
        {text && (
          <Txt v="body" color={C.dim}>
            {text}
          </Txt>
        )}
        <Card style={s.list}>
          {options.map((o, i) => (
            <ChoiceRow key={i} choice={o} on={value !== undefined && o.value === value} last={i === options.length - 1} onPick={onPick} />
          ))}
        </Card>
      </SheetScroll>
    </Sheet>
  );
}

function ChoiceRow<V>({ choice: o, on, last, onPick }: { choice: Choice<V>; on: boolean; last: boolean; onPick: (v: V) => void }) {
  const { close } = useSheet();
  const fg = o.danger ? C.red : C.ink;
  return (
    <Press
      disabled={o.disabled}
      style={[s.choice, !last && s.choiceLine]}
      testID={`choice-${typeof o.value === 'string' ? o.value : o.label.toLowerCase().replace(/\W+/g, '-')}`}
      accessibilityLabel={o.label}
      accessibilityState={{ selected: on }}
      onPress={() => {
        haptic.tick();
        close();
        onPick(o.value);
      }}
    >
      {o.lead && <View style={s.lead}>{o.lead}</View>}
      {o.icon && <Ic name={o.icon} size={20} color={o.danger ? C.red : C.dim} />}
      <View style={s.grow}>
        <Txt v="body" color={fg}>
          {o.label}
        </Txt>
        {o.hint && <Txt v="small">{o.hint}</Txt>}
      </View>
      {on && <Ic name="check" size={20} color={C.accent} weight={2.2} />}
    </Press>
  );
}

export const openChoice = <V,>(spec: { title: string; text?: string; options: readonly Choice<V>[]; value?: V; onPick: (v: V) => void; testID?: string }): void => {
  openSheet((p) => <ChoiceSheet {...p} {...spec} />);
};

// ── are you sure ─────────────────────────────────────────────────────────────

interface ConfirmSpec {
  title: string;
  text?: string;
  yes: string;
  no?: string;
  danger?: boolean;
  onYes: () => void;
  onNo?: () => void;
}

function ConfirmBody({ title, text, yes, no = 'Cancel', danger = false, onYes, onNo }: ConfirmSpec) {
  const { close } = useSheet();
  return (
    <View style={s.confirm}>
      <Txt v="h1">{title}</Txt>
      {text && (
        <Txt v="body" color={C.dim}>
          {text}
        </Txt>
      )}
      <View style={s.confirmRow}>
        <Btn title={no} wide onPress={() => (close(), onNo?.())} testID="confirm-no" />
        <Btn title={yes} wide kind={danger ? 'danger' : 'primary'} onPress={() => (close(), onYes())} testID="confirm-yes" />
      </View>
    </View>
  );
}

/** Ask before something that is hard to take back. */
export const askFirst = (spec: ConfirmSpec): void => {
  openSheet((p) => (
    <Sheet {...p} label={spec.title} testID="confirm-sheet" onDismiss={spec.onNo}>
      <ConfirmBody {...spec} />
    </Sheet>
  ));
};

const s = StyleSheet.create({
  grow: { flex: 1 },
  // marks differ in width; the words after them start at one line
  lead: { width: 20, alignItems: 'center' },
  pad: { paddingHorizontal: GUTTER, paddingTop: 4, gap: 14 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  monthHead: { flexDirection: 'row', alignItems: 'center', marginTop: -6, marginRight: -8 },
  week: { flexDirection: 'row' },
  day: { flex: 1, height: 44, alignItems: 'center', justifyContent: 'center' },
  dayDot: { width: 38, height: 38, borderRadius: 19, alignItems: 'center', justifyContent: 'center' },
  mark: { position: 'absolute', bottom: 3, width: 5, height: 5, borderRadius: 3 },
  wheels: { flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 10 },
  wheelBand: { position: 'absolute', left: 0, right: 0, top: ITEM * ((SEEN - 1) / 2), height: ITEM, borderRadius: R.sm, backgroundColor: C.fillSoft },
  wheelItem: { height: ITEM, alignItems: 'center', justifyContent: 'center' },
  list: { paddingVertical: 2 },
  choice: { flexDirection: 'row', alignItems: 'center', gap: 13, minHeight: 54, paddingVertical: 9 },
  choiceLine: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.border2 },
  confirm: { paddingHorizontal: GUTTER + 2, paddingTop: 8, gap: 12 },
  confirmRow: { flexDirection: 'row', gap: 10, marginTop: 8 },
  mono: { fontFamily: F.mono },
});
