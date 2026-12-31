/**
 * One day on the clock. Tap an empty hour to put something there, tap a block to
 * open it, hold one to pick it up and slide it, pull its lower edge to make it
 * longer. What was really clocked runs down the left as a thin line.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { runOnJS, scrollTo, useAnimatedRef, useAnimatedScrollHandler, useAnimatedStyle, useFrameCallback, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import Svg, { Defs, Line, Pattern, Rect } from 'react-native-svg';

import { expandWindows, type Instant } from '@prisms/core';
import type { AgendaBlock } from '@prisms/ui';
import { dayBounds, fmtDuration } from '@prisms/ui/model/agenda-days';
import { blockedInDay, laneLayout, regionsInDay } from '@prisms/ui/model/agenda-fit';
import { useSnapPref } from '@prisms/ui/model/agenda-snap';
import { focusCount, isFocus, poolLines, runsIn } from '@prisms/ui/model/focus-session';
import { projectVisionHex } from '@prisms/ui/model/project-mark';
import { tr } from '@prisms/ui/model/terms';

import { mix, withAlpha } from '../color';
import { useCmd } from '../lib/app';
import { attempt } from '../tasks/parts';
import { C, F, R } from '../theme';
import { useTimers } from '../timers/timers';
import { HOLDS_OTHERS, Press } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Ic } from '../ui/icon';
import { useDockSpace } from '../ui/page';
import { showToast } from '../ui/overlay';
import { Txt } from '../ui/text';
import { blockHex, minuteOf, NO_VISION, type AgendaDays } from './agenda-data';
import { shortClock, spanText } from './time';

const HOUR = 62;
const PX = HOUR / 60;
const DAY_MIN = 24 * 60;
/** The hours' own column. */
const LEFT = 52;
const RIGHT = 14;
/** A block is never drawn shorter than a finger can press. */
const MIN_H = 27;
/** A block's title, its time and its padding; under them, a line for each task of a focus session. */
const HEAD_H = 46;
const TASK_H = 19;
const OPEN_AT = 7;

const HOURS = Array.from({ length: 25 }, (_, h) => h);

export function Timeline({ days, date, onSlot, onBlock, onEntry }: { days: AgendaDays; date: string; onSlot: (minute: number) => void; onBlock: (b: AgendaBlock) => void; onEntry: (taskId: string) => void }) {
  const { tz, format, now, today, agenda, tree } = days;
  const dock = useDockSpace();
  const { timers } = useTimers();
  const scroller = useAnimatedRef<Animated.ScrollView>();
  const y = useSharedValue(0);
  const top = useSharedValue(0);
  const height = useSharedValue(0);
  const snap = useSnapPref();

  const start = dayBounds(date, tz).start;
  const blocks = days.timed(date);
  const spans = useMemo(
    () =>
      blocks.map((b) => {
        const from = Math.max(0, minuteOf(b.startsAt, date, tz));
        const to = Math.min(DAY_MIN, minuteOf(b.endsAt, date, tz));
        // side by side by what is DRAWN: two short blocks that would cover each other share the width
        return { id: b.id, block: b, start: from, end: Math.max(to, from + MIN_H / PX), to };
      }),
    [blocks, date, tz],
  );
  const lanes = useMemo(() => laneLayout(spans), [spans]);
  const closed = useMemo(() => {
    const { start: from, end } = dayBounds(date, tz);
    const windows = expandWindows(agenda.input.windows, tz, { from: from as Instant, to: end as Instant });
    return windows.length === 0 ? [] : blockedInDay(regionsInDay(windows, from as Instant, DAY_MIN), DAY_MIN);
  }, [agenda.input.windows, date, tz]);

  const nowMin = date === today ? minuteOf(now, date, tz) : null;
  // opens with now a third of the way down (today), else at the first block or the morning
  const opening = useCallback(() => {
    const first = spans[0]?.start;
    const at = nowMin !== null ? nowMin / 60 - 1.6 : Math.min(OPEN_AT, first === undefined ? OPEN_AT : first / 60 - 0.5);
    return Math.max(0, at) * HOUR;
  }, [nowMin, spans]);
  const opened = useRef<string | null>(null);
  const open = useRef(opening);
  open.current = opening;
  useEffect(() => {
    if (opened.current === date) return;
    const animated = opened.current !== null;
    opened.current = date;
    // once laid out: a scroll before that is lost
    const id = setTimeout(() => scroller.current?.scrollTo({ y: open.current(), animated }), animated ? 0 : 60);
    return () => clearTimeout(id);
  }, [date, scroller]);

  const onScroll = useAnimatedScrollHandler((e) => {
    y.value = e.contentOffset.y;
  });
  const root = useRef<View>(null);
  const measure = (e: LayoutChangeEvent) => {
    height.value = e.nativeEvent.layout.height;
    root.current?.measureInWindow((_x, wy) => {
      top.value = wy;
    });
  };

  const live = timers.filter((t) => Date.parse(t.entry.started_at) < start + DAY_MIN * 60_000 && now >= start);
  return (
    <View ref={root} style={s.root} onLayout={measure}>
      <Animated.ScrollView
        ref={scroller}
        testID="timeline"
        showsVerticalScrollIndicator={false}
        overScrollMode="never"
        nestedScrollEnabled
        scrollEventThrottle={16}
        onScroll={onScroll}
        contentContainerStyle={{ paddingTop: 10, paddingBottom: dock + 16 }}
      >
        <Press
          style={s.day}
          dim={1}
          accessibilityLabel="The day. Tap a time to add something"
          {...HOLDS_OTHERS}
          testID="timeline-day"
          onPress={(e) => {
            const step = Math.max(15, snap);
            const minute = Math.max(0, Math.min(DAY_MIN - step, Math.floor(e.nativeEvent.locationY / PX / step) * step));
            haptic.tick();
            onSlot(minute);
          }}
        >
          {closed.map((r) => (
            <View key={r.startMin} pointerEvents="none" style={[s.closed, { top: r.startMin * PX, height: (r.endMin - r.startMin) * PX }]} />
          ))}
          {HOURS.map((h) => (
            <View key={h} pointerEvents="none" style={[s.hour, { top: h * HOUR }]}>
              <Txt style={s.hourText} maxFontSizeMultiplier={1.1}>
                {h % 24 === 0 && h > 0 ? '' : shortClock(start + h * 3_600_000, tz, format)}
              </Txt>
              <View style={s.hourLine} />
            </View>
          ))}
          {days.logged(date).map((e) => (
            <Logged key={e.id} from={minuteOf(e.startsAt, date, tz)} to={minuteOf(e.endsAt, date, tz)} hex={projectVisionHex(tree, e.taskId) ?? NO_VISION} onPress={() => onEntry(e.taskId)} label={e.title} />
          ))}
          {live.map((t) => (
            <Logged key={t.entry.id} from={minuteOf(Date.parse(t.entry.started_at), date, tz)} to={Math.min(DAY_MIN, minuteOf(now, date, tz))} hex={C.door} onPress={() => onEntry(t.entry.task_id)} label={t.task?.title ?? 'Running'} />
          ))}
          <View style={s.column} pointerEvents="box-none">
            {spans.map((x) => {
              const lane = lanes.get(x.id)!;
              return (
                <Placed
                  key={x.id}
                  days={days}
                  block={x.block}
                  date={date}
                  from={x.start}
                  to={x.to}
                  lane={lane.lane}
                  lanes={lane.lanes}
                  snap={snap}
                  onOpen={onBlock}
                  scroll={{ y, top, height, dock, to: scroller }}
                />
              );
            })}
          </View>
          {nowMin !== null && (
            <View pointerEvents="none" style={[s.now, { top: nowMin * PX }]} testID="now-line">
              <View style={s.nowDot} />
              <View style={s.nowLine} />
            </View>
          )}
        </Press>
      </Animated.ScrollView>
    </View>
  );
}

/** What was clocked: a thin line beside the plan, so the two can be compared. */
function Logged({ from, to, hex, onPress, label }: { from: number; to: number; hex: string; onPress: () => void; label: string }) {
  const a = Math.max(0, from);
  const b = Math.min(DAY_MIN, to);
  if (b <= a) return null;
  return (
    <Press onPress={onPress} hitSlop={{ left: 14, right: 4 }} accessibilityLabel={`Clocked: ${label}`} style={[s.logged, { top: a * PX, height: Math.max(5, (b - a) * PX) }]}>
      <View style={[s.loggedBar, { backgroundColor: hex }]} />
    </Press>
  );
}

// ── a block ──────────────────────────────────────────────────────────────────

interface ScrollRefs {
  y: SharedValue<number>;
  top: SharedValue<number>;
  height: SharedValue<number>;
  dock: number;
  to: ReturnType<typeof useAnimatedRef<Animated.ScrollView>>;
}

/** Near the edge of what can be seen, the hours come to meet the finger. */
const EDGE = 72;

const Placed = memo(function Placed({
  days,
  block: b,
  date,
  from,
  to,
  lane,
  lanes,
  snap,
  onOpen,
  scroll,
}: {
  days: AgendaDays;
  block: AgendaBlock;
  date: string;
  from: number;
  to: number;
  lane: number;
  lanes: number;
  snap: number;
  onOpen: (b: AgendaBlock) => void;
  scroll: ScrollRefs;
}) {
  const commands = useCmd();
  const { runningIds } = useTimers();
  const { tz, format, tree } = days;
  const suggested = b.status === 'suggested';
  const free = !suggested && !b.anchored;
  const base = dayBounds(date, tz).start;

  /** Where it would land, in minutes; null while it is at rest. */
  const [held, setHeld] = useState<{ from: number; to: number } | null>(null);
  const mode = useSharedValue<0 | 1 | 2>(0); // 1 carried, 2 its lower edge pulled
  const pull = useSharedValue(0);
  const finger = useSharedValue(0);
  const startY = useSharedValue(0);
  const travel = useSharedValue(0);
  const lift = useSharedValue(0);
  const last = useRef({ from, to });

  const { y, top, height, dock, to: scroller } = scroll;

  const show = (m: 1 | 2, px: number) => {
    const by = Math.round(px / PX / snap) * snap;
    const length = to - from;
    let next: { from: number; to: number };
    if (m === 1) {
      // lands on the snap lines whatever minute it started on
      const at = Math.max(0, Math.min(DAY_MIN - length, Math.round((from + px / PX) / snap) * snap));
      next = { from: at, to: at + length };
    } else next = { from, to: Math.max(from + snap, Math.min(DAY_MIN, Math.round((to + by) / snap) * snap)) };
    if (next.from === last.current.from && next.to === last.current.to) return;
    last.current = next;
    haptic.tick();
    setHeld(next);
  };
  const begin = () => {
    last.current = { from, to };
    haptic.bump();
    setHeld({ from, to });
  };
  const drop = () => {
    const next = last.current;
    if (next.from === from && next.to === to) return setHeld(null);
    const iso = (m: number) => new Date(base + m * 60_000).toISOString();
    haptic.done();
    void attempt(() => commands.moveBlock(b.id, iso(next.from), iso(next.to))).then((ok) => {
      if (ok) showToast({ text: `${b.title}: ${spanText(base + next.from * 60_000, base + next.to * 60_000, tz, format)}`, icon: 'cal', action: { label: 'Undo', onPress: () => void attempt(() => commands.moveBlock(b.id, new Date(b.startsAt).toISOString(), new Date(b.endsAt).toISOString())) } });
      setHeld(null);
    });
  };

  const settle = () => {
    'worklet';
    if (mode.value === 0) return;
    mode.value = 0;
    pull.value = withTiming(0, { duration: 120 });
    lift.value = withTiming(0, { duration: 140 });
    runOnJS(drop)();
  };
  const gestureFor = (m: 1 | 2) =>
    Gesture.Pan()
      .enabled(free)
      .activateAfterLongPress(m === 1 ? 260 : 120)
      .shouldCancelWhenOutside(false)
      .onStart((e) => {
        mode.value = m;
        startY.value = y.value;
        travel.value = 0;
        finger.value = e.absoluteY;
        lift.value = withTiming(1, { duration: 140 });
        runOnJS(begin)();
      })
      .onUpdate((e) => {
        travel.value = e.translationY;
        finger.value = e.absoluteY;
        const px = e.translationY + (y.value - startY.value);
        pull.value = px;
        runOnJS(show)(m, px);
      })
      .onEnd(settle)
      .onFinalize(settle);

  // hours slide by while it is held near an edge
  useFrameCallback((f) => {
    if (mode.value === 0) return;
    const at = finger.value - top.value;
    const bottom = height.value - dock;
    const near = at < EDGE ? (at - EDGE) / EDGE : at > bottom - EDGE ? (at - bottom + EDGE) / EDGE : 0;
    if (near === 0) return;
    const step = Math.max(-1, Math.min(1, near)) * 0.62 * (f.timeSincePreviousFrame ?? 16);
    const next = Math.max(0, Math.min(DAY_MIN * PX + 26 + dock - height.value, y.value + step));
    if (Math.abs(next - y.value) < 0.5) return;
    scrollTo(scroller, 0, next, false);
    y.value = next;
    pull.value = travel.value + (next - startY.value);
    runOnJS(show)(mode.value as 1 | 2, pull.value);
  });

  const h = Math.max(MIN_H, (to - from) * PX - 2);
  const place = useAnimatedStyle(() => ({
    transform: [{ translateY: mode.value === 1 ? pull.value : 0 }, { scale: 1 + lift.value * 0.02 }],
    height: mode.value === 2 ? Math.max(MIN_H, h + pull.value) : h,
    zIndex: mode.value === 0 ? 2 : 20,
  }));

  const hex = blockHex(tree, b);
  const pool = isFocus(b) ? b.focusTasks : null;
  const listed = pool && poolLines(Math.floor((h - HEAD_H) / TASK_H), pool.length);
  const live = runsIn(b, runningIds) && b.startsAt <= days.now && b.endsAt > days.now;
  const busy = b.blockKind === 'timeblock' && !pool;
  const tint = hex ?? (b.blockKind === 'break' ? C.teal : C.slate);
  const done = pool ? pool.length > 0 && pool.every((t) => t.done) : b.taskId !== null && (tree.byId.get(b.taskId)?.completed_at ?? null) !== null;
  const times = held ? spanText(base + held.from * 60_000, base + held.to * 60_000, tz, format) : spanText(b.startsAt, b.endsAt, tz, format);
  const small = h < 44;
  return (
    <Animated.View
      style={[s.placed, { top: from * PX + 1, left: `${(lane / lanes) * 100}%`, width: `${100 / lanes}%` }, place]}
      testID={`block-${b.id}`}
    >
      <GestureDetector gesture={gestureFor(1)}>
        <View style={[s.block, { backgroundColor: suggested ? C.surface : busy ? C.slateBg : mix(tint, 0.13), borderColor: suggested ? tint : held ? tint : 'transparent' }, suggested && s.dashed, held && s.held]}>
          {b.blockKind === 'timeblock' && b.blocksOthers && <Stripes />}
          <Press style={[s.blockIn, small && s.blockSmall]} dim={0.7} onPress={() => onOpen(b)} accessibilityLabel={`${b.title}, ${times}${pool ? `, ${tr(focusCount(pool))}` : ''}`} testID={`open-block-${b.id}`}>
            <View style={[s.edge, { backgroundColor: busy ? withAlpha(C.slate, 0.4) : tint }]} />
            <View style={s.text}>
              <View style={s.titleLine}>
                {live && <View style={s.live} />}
                {b.anchored && <Ic name="lock" size={12} color={C.dim} weight={2.2} />}
                {pool && <Ic name="target" size={13} color={tint} weight={2.2} />}
                {b.blockKind === 'break' && <Ic name="coffee" size={13} color={C.teal} weight={2} />}
                <Txt v="smallMedium" color={done ? C.dim : C.ink} numberOfLines={small ? 1 : 2} style={[s.shrink, done && s.done]}>
                  {b.title}
                </Txt>
                {small && (
                  <Txt style={s.times} numberOfLines={1}>
                    {times}
                  </Txt>
                )}
              </View>
              {!small && (
                <Txt style={s.times} numberOfLines={1}>
                  {suggested ? 'Suggested · ' : ''}
                  {times}
                  {held ? ` · ${fmtDuration(held.to - held.from)}` : pool && pool.length > 0 && !(listed && listed.shown > 0) ? ` · ${tr(focusCount(pool))}` : ''}
                </Txt>
              )}
              {pool && listed && listed.shown > 0 && (
                <View style={s.pool}>
                  {pool.slice(0, listed.shown).map((t) => (
                    <View key={t.id} style={s.poolRow}>
                      <View style={[s.ring, { borderColor: t.done ? C.green : tint }, t.done && s.ringDone]} />
                      <Txt style={[s.times, s.shrink, { color: t.done ? C.dim : C.ink }, t.done && s.done]} numberOfLines={1}>
                        {t.title}
                      </Txt>
                    </View>
                  ))}
                  {listed.more > 0 && <Txt style={s.times}>{listed.more} more</Txt>}
                </View>
              )}
            </View>
          </Press>
        </View>
      </GestureDetector>
      {free && h >= 40 && (
        <GestureDetector gesture={gestureFor(2)}>
          <View style={s.grip} hitSlop={{ top: 6, bottom: 12 }} accessibilityLabel={`Change how long ${b.title} takes`}>
            <View style={[s.gripBar, { backgroundColor: withAlpha(tint, 0.45) }]} />
          </View>
        </GestureDetector>
      )}
    </Animated.View>
  );
});

/** Time nothing else may go in, drawn as on the platform: slanted lines. */
const Stripes = memo(function Stripes() {
  return (
    <Svg style={StyleSheet.absoluteFill} pointerEvents="none">
      <Defs>
        <Pattern id="kept" width={9} height={9} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
          <Line x1={0} y1={0} x2={0} y2={9} stroke={withAlpha(C.slate, 0.22)} strokeWidth={3} />
        </Pattern>
      </Defs>
      <Rect width="100%" height="100%" fill="url(#kept)" />
    </Svg>
  );
});

const s = StyleSheet.create({
  root: { flex: 1 },
  shrink: { flexShrink: 1 },
  day: { height: DAY_MIN * PX },
  column: { position: 'absolute', top: 0, bottom: 0, left: LEFT, right: RIGHT },
  closed: { position: 'absolute', left: 0, right: 0, backgroundColor: 'rgba(14,23,38,0.028)' },
  // as tall as its label: in a row without height the text is measured to nothing
  hour: { position: 'absolute', left: 0, right: 0, flexDirection: 'row', alignItems: 'center', height: 16, marginTop: -8 },
  hourText: { width: LEFT - 14, textAlign: 'right', fontFamily: F.medium, fontSize: 11.5, lineHeight: 15, color: C.faint, includeFontPadding: false },
  hourLine: { flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: C.border2, marginLeft: 14 },
  logged: { position: 'absolute', left: LEFT - 8, width: 5 },
  loggedBar: { flex: 1, borderRadius: 3 },
  now: { position: 'absolute', left: LEFT - 9, right: 0, height: 0, flexDirection: 'row', alignItems: 'center', zIndex: 10 },
  nowDot: { width: 9, height: 9, borderRadius: 5, backgroundColor: C.red },
  nowLine: { flex: 1, height: 1.6, backgroundColor: C.red },
  placed: { position: 'absolute', paddingRight: 4 },
  block: { flex: 1, borderRadius: R.sm, borderWidth: 1.4, overflow: 'hidden' },
  dashed: { borderStyle: 'dashed' },
  held: { boxShadow: '0px 10px 26px rgba(16,24,40,0.22)' },
  blockIn: { flex: 1, flexDirection: 'row' },
  blockSmall: { alignItems: 'center' },
  edge: { width: 3.5, alignSelf: 'stretch' },
  text: { flex: 1, paddingHorizontal: 9, paddingVertical: 4, gap: 1 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  done: { textDecorationLine: 'line-through' },
  times: { fontFamily: F.text, fontSize: 12, lineHeight: 16, color: C.dim, includeFontPadding: false },
  live: { width: 8, height: 8, borderRadius: 4, backgroundColor: C.door },
  pool: { gap: 3, paddingTop: 3 },
  poolRow: { flexDirection: 'row', alignItems: 'center', gap: 7, height: 16 },
  ring: { width: 8, height: 8, borderRadius: 4, borderWidth: 1.5 },
  ringDone: { backgroundColor: C.green },
  // held anywhere along the bottom edge; its bar is at the right, clear of the words in a short block
  grip: { position: 'absolute', left: 0, right: 4, bottom: -2, height: 15, alignItems: 'flex-end', justifyContent: 'center', paddingRight: 12 },
  gripBar: { width: 24, height: 4, borderRadius: 2 },
});
