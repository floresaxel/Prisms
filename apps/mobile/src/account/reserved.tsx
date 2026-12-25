/** Reserved hours: the stretches of every day kept free of scheduled work. One day as a bar, and each stretch as a row. */
import { StyleSheet, View } from 'react-native';

import { normalizeReserved, reservedLength, reservedSpans, type ReservedRange } from '@prisms/core';
import { useUserSettings } from '@prisms/ui';
import { useClockFormatPref, type ClockFormat } from '@prisms/ui/model/clock-format';
import { hm } from '@prisms/ui/model/habit-board';
import { tr } from '@prisms/ui/model/terms';

import { useCmd } from '../lib/app';
import { attempt } from '../tasks/parts';
import { AddRow } from '../tasks/row';
import { shortTime } from '../today/time';
import { C } from '../theme';
import { IconBtn, Press } from '../ui/controls';
import { Card } from '../ui/layout';
import { openSheet, showToast } from '../ui/overlay';
import { TimeSheet } from '../ui/pickers';
import { Txt } from '../ui/text';
import { roomFor } from './room';

const DAY = 1440;
const MOST = 12;

const pad = (n: number): string => String(n).padStart(2, '0');
const hhmm = (min: number): string => `${pad(Math.floor((min % DAY) / 60))}:${pad(min % 60)}`;
const minutesOf = (at: string): number => {
  const [h, m] = at.split(':').map(Number) as [number, number];
  return h * 60 + m;
};

export function ReservedHours() {
  const commands = useCmd();
  const { reservedHours } = useUserSettings();
  const format = useClockFormatPref();
  const save = (next: readonly ReservedRange[]) => void attempt(() => commands.updateSettings({ reserved_hours: normalizeReserved(next) }));

  const pick = (i: number, end: 'start' | 'end') => {
    const r = reservedHours[i]!;
    openSheet((p) => (
      <TimeSheet
        {...p}
        title={end === 'start' ? 'Free from' : 'Free until'}
        value={hhmm(r[end])}
        onPick={(at) => {
          const next = { ...r, [end]: minutesOf(at) };
          if (next.start === next.end) return showToast({ text: 'It has to start and end at different times.', icon: 'alert', tone: 'bad' });
          save(reservedHours.map((x, k) => (k === i ? next : x)));
        }}
      />
    ));
  };
  const add = () => {
    const room = roomFor(reservedHours);
    if (room === null) return showToast({ text: 'There is no free hour left in the day.', icon: 'alert' });
    save([...reservedHours, room]);
  };
  return (
    <Card style={s.card} testID="reserved-hours">
      <View style={s.words}>
        <Txt v="body">Reserved hours</Txt>
        <Txt v="small">{tr('Kept free of scheduled work, every day.')}</Txt>
      </View>
      <Day reserved={reservedHours} format={format} />
      {reservedHours.map((r, i) => (
        <View key={`${r.start}-${r.end}`} style={s.row}>
          <Press style={s.time} onPress={() => pick(i, 'start')} accessibilityLabel={`From ${shortTime(hhmm(r.start), format)}`} testID={`reserved-start-${i}`}>
            <Txt v="bodyMedium">{shortTime(hhmm(r.start), format)}</Txt>
          </Press>
          <Txt v="small">to</Txt>
          <Press style={s.time} onPress={() => pick(i, 'end')} accessibilityLabel={`Until ${shortTime(hhmm(r.end), format)}`} testID={`reserved-end-${i}`}>
            <Txt v="bodyMedium">{shortTime(hhmm(r.end), format)}</Txt>
          </Press>
          <Txt v="small" style={s.grow} numberOfLines={1}>
            {hm(reservedLength(r))}
          </Txt>
          <IconBtn name="x" label="Open these hours again" size={18} onPress={() => save(reservedHours.filter((_, k) => k !== i))} testID={`reserved-remove-${i}`} />
        </View>
      ))}
      {reservedHours.length < MOST && <AddRow label="Keep more hours free" onPress={add} testID="reserved-add" />}
    </Card>
  );
}

/** Midnight to midnight: striped is reserved, plain is open. */
function Day({ reserved, format }: { reserved: readonly ReservedRange[]; format: ClockFormat }) {
  return (
    <View accessible accessibilityLabel="The reserved hours of the day">
      <View style={s.bar}>
        {reservedSpans(reserved).map((x) => (
          <View key={x.start} style={[s.span, { left: `${(x.start / DAY) * 100}%`, width: `${((x.end - x.start) / DAY) * 100}%` }]} />
        ))}
      </View>
      <View style={s.scale}>
        {[0, 6, 12, 18, 24].map((h) => (
          <Txt key={h} v="tiny" color={C.faint}>
            {format === '24h' ? pad(h % 24) : `${h % 12 === 0 ? 12 : h % 12}${h % 24 < 12 ? 'am' : 'pm'}`}
          </Txt>
        ))}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  grow: { flex: 1 },
  card: { gap: 10, paddingBottom: 6 },
  words: { gap: 2 },
  bar: { height: 14, borderRadius: 5, backgroundColor: C.blueBg, overflow: 'hidden' },
  span: { position: 'absolute', top: 0, bottom: 0, backgroundColor: C.slate, opacity: 0.32 },
  scale: { flexDirection: 'row', justifyContent: 'space-between', paddingTop: 5 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 44 },
  time: { minHeight: 38, paddingHorizontal: 12, borderRadius: 11, backgroundColor: C.fill, justifyContent: 'center' },
});
