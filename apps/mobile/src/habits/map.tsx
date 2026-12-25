/**
 * The consistency map: a column a week, Monday to Sunday, darker the more of the
 * day's goal was done. Tapping a day says what happened on it, and with one habit
 * picked it can be put right.
 */
import { useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import Svg, { Rect } from 'react-native-svg';

import { addDays, weekStart, type IsoDate } from '@prisms/core';
import { MONTHS_SHORT } from '@prisms/ui/model/agenda-days';
import type { BoardEntry } from '@prisms/ui/model/use-habit-board';

import { dayWord } from '../tasks/parts';
import { C, F } from '../theme';
import { Btn, Touch } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Txt } from '../ui/text';
import { mapCells, type MapCell } from './logic';

/** The web's gold, from nothing to all of it. */
const SHADE = ['#e6e9ee', '#fdeec8', '#fad783', '#f7bd35', '#eb9a00'] as const;
const DAYS = 22;
const TOP = 18;

export function HabitMap({ entries, pick, weeks, today, onToggle, testID }: { entries: readonly BoardEntry[]; pick: BoardEntry | null; weeks: number; today: IsoDate; onToggle?: (date: IsoDate, done: boolean) => void; testID?: string }) {
  const [width, setWidth] = useState(0);
  const [at, setAt] = useState<IsoDate | null>(null);
  const scroller = useRef<ScrollView>(null);
  const first = addDays(weekStart(today), -7 * (weeks - 1));
  const cells = useMemo(() => mapCells(entries, pick, first, today), [entries, pick, first, today]);

  const gap = 3;
  const fits = width > 0 ? (width - DAYS - gap * (weeks - 1)) / weeks : 0;
  // a year of weeks slides sideways instead of shrinking to dots
  const size = Math.min(22, Math.max(13, fits));
  const step = size + gap;
  const gridW = weeks * step - gap;
  const height = TOP + 7 * step - gap;
  const slides = fits > 0 && fits < 13;
  const cols = Array.from({ length: weeks }, (_, i) => addDays(first, i * 7));
  const shown = at === null ? undefined : cells.get(at);

  const press = (x: number, y: number) => {
    const col = Math.floor(x / step);
    const row = Math.floor((y - TOP) / step);
    if (col < 0 || col >= weeks || row < 0 || row > 6) return;
    const date = addDays(first, col * 7 + row);
    if (date > today) return;
    haptic.tick();
    setAt(date === at ? null : date);
  };

  return (
    <View testID={testID} onLayout={(e) => setWidth(Math.floor(e.nativeEvent.layout.width))}>
      {width > 0 && (
        <View style={s.row}>
          <View style={{ width: DAYS, paddingTop: TOP }}>
            {['Mon', '', 'Wed', '', 'Fri', '', 'Sun'].map((d, i) => (
              <Txt key={i} style={[s.day, { height: step, lineHeight: size }]} maxFontSizeMultiplier={1}>
                {d.slice(0, 1)}
              </Txt>
            ))}
          </View>
          <ScrollView
            ref={scroller}
            horizontal
            scrollEnabled={slides}
            nestedScrollEnabled
            showsHorizontalScrollIndicator={false}
            overScrollMode="never"
            // the latest weeks first
            onContentSizeChange={() => slides && scroller.current?.scrollToEnd({ animated: false })}
          >
            <Touch onPress={(e) => press(e.nativeEvent.locationX, e.nativeEvent.locationY)} accessibilityLabel={pick ? `${pick.view.habit.title} by day` : 'Daily habits by day'}>
              <View pointerEvents="none">
                <Svg width={gridW} height={height}>
                  {cols.map((w, c) =>
                    Array.from({ length: 7 }, (_, r) => {
                      const date = addDays(w, r);
                      const cell = cells.get(date);
                      if (!cell || date > today) return null;
                      return <Cell key={date} cell={cell} x={c * step} y={TOP + r * step} size={size} today={date === today} on={date === at} />;
                    }),
                  )}
                </Svg>
                {cols.map((w, c) => {
                  const month = w.slice(5, 7);
                  if (c === 0 ? cols[2]?.slice(5, 7) !== month : cols[c - 1]!.slice(5, 7) === month) return null;
                  return (
                    <Txt key={w} style={[s.month, { left: c * step }]} maxFontSizeMultiplier={1}>
                      {MONTHS_SHORT[Number(month) - 1]}
                    </Txt>
                  );
                })}
              </View>
            </Touch>
          </ScrollView>
        </View>
      )}
      <View style={s.foot}>
        {shown ? (
          <>
            <Txt v="small" style={s.grow} numberOfLines={2}>
              <Txt v="smallMedium" color={C.ink}>
                {dayWord(shown.date, today)}
              </Txt>
              {`  ${shown.text}`}
            </Txt>
            {onToggle && shown.editable && <Btn title={shown.done ? 'Take it back' : 'Mark it done'} small onPress={() => onToggle(shown.date, shown.done)} testID="map-toggle" />}
          </>
        ) : (
          <>
            <Txt v="tiny" style={s.grow}>
              {onToggle ? 'Tap a day to see it or put it right' : 'Tap a day to see it'}
            </Txt>
            <Txt v="tiny">Less</Txt>
            {SHADE.map((c) => (
              <View key={c} style={[s.key, { backgroundColor: c }]} />
            ))}
            <Txt v="tiny">More</Txt>
          </>
        )}
      </View>
    </View>
  );
}

function Cell({ cell, x, y, size, today, on }: { cell: MapCell; x: number; y: number; size: number; today: boolean; on: boolean }) {
  const line = on ? C.accent : today ? C.ink : cell.kind === 'none' ? C.border : cell.kind === 'covered' ? '#f3e2b8' : undefined;
  const w = on ? 2 : today ? 1.6 : 1;
  const inset = line ? w / 2 : 0;
  return (
    <Rect
      x={x + inset}
      y={y + inset}
      width={size - inset * 2}
      height={size - inset * 2}
      rx={3.5}
      fill={cell.kind === 'none' ? 'transparent' : cell.kind === 'covered' ? '#fbf4e2' : SHADE[cell.level]}
      stroke={line}
      strokeWidth={line ? w : 0}
    />
  );
}

const s = StyleSheet.create({
  grow: { flex: 1 },
  row: { flexDirection: 'row' },
  day: { fontFamily: F.medium, fontSize: 10.5, color: C.faint, includeFontPadding: false },
  month: { position: 'absolute', top: 0, fontFamily: F.medium, fontSize: 10.5, lineHeight: 14, color: C.faint, includeFontPadding: false },
  foot: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 40, paddingTop: 6 },
  key: { width: 11, height: 11, borderRadius: 3 },
});
