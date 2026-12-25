/**
 * The dock: the five places, and a + that captures from any of them. A running
 * timer (or a break) sits right above it, so what you are doing is never more
 * than a glance and a thumb away.
 */
import { useEffect } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import type { BottomTabBarProps } from '@react-navigation/bottom-tabs';
import Animated, { FadeInDown, FadeOutDown, useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { breakRemainingMs, formatCountdown } from '@prisms/ui/model/break';
import { formatElapsed } from '@prisms/ui/model/format';
import { useTerms } from '@prisms/ui/model/terms';

import { useSecond } from './lib/clock';
import type { TabName } from './nav';
import { C, F, R, SHADOW } from './theme';
import { useTimerLine } from './timers/sheets';
import { useTimers } from './timers/timers';
import { Press } from './ui/controls';
import { haptic } from './ui/haptics';
import { Ic, type IconName } from './ui/icon';
import { behindButtons, FadeEdge } from './ui/layout';
import { Mark } from './ui/marks';
import { useKeyboardShown } from './ui/overlay';
import { Ticking, Txt } from './ui/text';

const DOCK_H = 64;
const PILL_H = 54;
const GAP = 8;
const SIDE = 14;

/** The room the pill above the dock takes: none while nothing runs. */
export function usePillHeight(): number {
  const { timers, activeBreak } = useTimers();
  return timers.length > 0 || activeBreak !== null ? PILL_H + GAP : 0;
}

/** How much of the bottom all of it covers. */
export function useDockHeight(): number {
  const insets = useSafeAreaInsets();
  return Math.max(insets.bottom, 8) + 8 + DOCK_H + usePillHeight();
}

const ICONS: Record<TabName, IconName | 'mark'> = { Plan: 'layers', Tasks: 'list', Today: 'mark', Habits: 'repeat', Journal: 'book' };

export function Dock({ state, navigation, onAdd, onRunning }: BottomTabBarProps & { onAdd: () => void; onRunning: () => void }) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const terms = useTerms();
  const typing = useKeyboardShown();
  const height = useDockHeight();
  const wide = Math.min(width, 560);
  const cell = (wide - SIDE * 2 - GAP - DOCK_H - 8) / state.routes.length;
  const x = useSharedValue(state.index);
  useEffect(() => {
    x.value = withSpring(state.index, { damping: 24, stiffness: 260, mass: 0.8 });
  }, [state.index, x]);
  const ring = Math.min(cell, DOCK_H - 8);
  const knob = useAnimatedStyle(() => ({ transform: [{ translateX: 4 + x.value * cell + (cell - ring) / 2 }] }));

  if (typing) return null;
  const label = (name: string) => (name === 'Tasks' ? terms.task.many : name);
  return (
    <View style={[s.wrap, { height }]} pointerEvents="box-none">
      <FadeEdge at="bottom" height={height + 10} solid={behindButtons(insets.bottom)} />
      <View style={[s.stack, { paddingBottom: Math.max(insets.bottom, 8) + 8, width: wide }]} pointerEvents="box-none">
        <NowPill onOpen={onRunning} />
        <View style={s.row} pointerEvents="box-none">
          <View style={s.dock} accessibilityRole="tablist">
            <Animated.View style={[s.knob, { width: ring, height: ring, borderRadius: ring / 2, top: (DOCK_H - ring) / 2 }, knob]} />
            {state.routes.map((route, i) => {
              const on = i === state.index;
              const name = route.name as TabName;
              const icon = ICONS[name];
              return (
                <Press
                  key={route.key}
                  dim={0.7}
                  style={[s.item, { width: cell }]}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: on }}
                  accessibilityLabel={label(name)}
                  testID={`tab-${name.toLowerCase()}`}
                  onPress={() => {
                    const e = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
                    if (on || e.defaultPrevented) return;
                    haptic.tick();
                    navigation.navigate(route.name);
                  }}
                >
                  {icon === 'mark' ? <Mark size={24} line={on ? C.ink : C.dim} /> : <Ic name={icon} size={22} color={on ? C.ink : C.dim} weight={1.7} />}
                  <Txt v="tiny" color={on ? C.ink : C.dim} numberOfLines={1} maxFontSizeMultiplier={1.1} style={s.word}>
                    {label(name)}
                  </Txt>
                </Press>
              );
            })}
          </View>
          <Press style={s.add} onPress={() => (haptic.tick(), onAdd())} accessibilityLabel={`Add a ${terms.task.one.toLowerCase()}`} testID="add">
            <Ic name="plus" size={25} color={C.ink} weight={2} />
          </Press>
        </View>
      </View>
    </View>
  );
}

/** The running timer on a page that covers the dock. */
export function PagePill({ onOpen }: { onOpen: () => void }) {
  const insets = useSafeAreaInsets();
  const { width } = useWindowDimensions();
  const typing = useKeyboardShown();
  const pill = usePillHeight();
  if (typing || pill === 0) return null;
  const under = Math.max(insets.bottom, 8) + 8;
  return (
    <View style={[s.wrap, { height: under + pill }]} pointerEvents="box-none">
      <FadeEdge at="bottom" height={under + pill + 10} solid={behindButtons(insets.bottom)} />
      <View style={[s.stack, { paddingBottom: under, width: Math.min(width, 560) }]} pointerEvents="box-none">
        <NowPill onOpen={onOpen} />
      </View>
    </View>
  );
}

/** What is running now: a tap opens it, the button stops it. On a break it counts the break down. */
function NowPill({ onOpen }: { onOpen: () => void }) {
  const { timers, activeBreak, clockOut, resumeFromBreak } = useTimers();
  const line = useTimerLine();
  if (activeBreak) {
    return (
      <Animated.View entering={FadeInDown.duration(220)} exiting={FadeOutDown.duration(160)} style={[s.pill, { backgroundColor: C.ink }]} testID="break-pill">
        <Press style={s.pillBody} onPress={onOpen} accessibilityLabel={`On a break. Then back to ${activeBreak.tasks.map((t) => t.title).join(', ')}`}>
          <BreakClock />
          <Txt v="bodySemi" color="#fff" numberOfLines={1} style={s.pillText}>
            {activeBreak.tasks.length > 0 ? `Break, then ${activeBreak.tasks[0]!.title}` : 'Break'}
          </Txt>
        </Press>
        <Press style={s.pillBtn} onPress={() => void resumeFromBreak()} accessibilityLabel="Clock back in" testID="pill-resume">
          <Ic name="play" size={18} color="#fff" weight={2.4} />
        </Press>
      </Animated.View>
    );
  }
  if (!line) return null;
  return (
    <Animated.View entering={FadeInDown.duration(220)} exiting={FadeOutDown.duration(160)} style={s.pill} testID="timer-pill">
      <Press style={s.pillBody} onPress={onOpen} accessibilityLabel={`Timing ${line.title}`} testID="timer-pill-open">
        <Elapsed since={line.startedAt} />
        <Txt v="bodySemi" color="#fff" numberOfLines={1} style={s.pillText}>
          {line.title}
        </Txt>
        {line.more > 0 && (
          <View style={s.more}>
            <Txt v="smallMedium" color="#fff">
              +{line.more}
            </Txt>
          </View>
        )}
      </Press>
      <Press style={s.pillBtn} onPress={() => (line.more > 0 ? onOpen() : clockOut(timers))} accessibilityLabel="Stop" testID="pill-stop">
        <View style={s.stop} />
      </Press>
    </Animated.View>
  );
}

export function Elapsed({ since, style, color = '#fff' }: { since: number; style?: object; color?: string }) {
  const now = useSecond();
  return (
    <Ticking style={[s.clock, style]} color={color} testID="elapsed">
      {formatElapsed(Math.max(0, now - since))}
    </Ticking>
  );
}

function BreakClock() {
  const { activeBreak } = useTimers();
  const now = useSecond();
  if (!activeBreak) return null;
  const left = breakRemainingMs(activeBreak, now);
  return (
    <Ticking style={s.clock} color={left <= -1000 ? '#ff9b9b' : '#fff'} testID="break-countdown">
      {formatCountdown(left)}
    </Ticking>
  );
}

const s = StyleSheet.create({
  wrap: { position: 'absolute', left: 0, right: 0, bottom: 0, alignItems: 'center' },
  // above the fade behind it, which has a z-index of its own
  stack: { position: 'absolute', bottom: 0, paddingHorizontal: SIDE, gap: GAP, zIndex: 5 },
  row: { flexDirection: 'row', gap: GAP },
  dock: { flex: 1, height: DOCK_H, borderRadius: DOCK_H / 2, backgroundColor: 'rgba(250,251,253,0.97)', flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4, ...SHADOW.float },
  knob: { position: 'absolute', left: 0, backgroundColor: '#fff', ...SHADOW.float },
  item: { height: DOCK_H, alignItems: 'center', justifyContent: 'center', gap: 3 },
  word: { fontSize: 11 },
  add: { width: DOCK_H, height: DOCK_H, borderRadius: DOCK_H / 2, backgroundColor: 'rgba(250,251,253,0.97)', alignItems: 'center', justifyContent: 'center', ...SHADOW.float },
  pill: { height: PILL_H, borderRadius: PILL_H / 2, backgroundColor: C.door, flexDirection: 'row', alignItems: 'center', paddingLeft: 18, paddingRight: 7, ...SHADOW.float },
  pillBody: { flex: 1, height: PILL_H, flexDirection: 'row', alignItems: 'center', gap: 11 },
  pillText: { flex: 1 },
  pillBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: 'rgba(255,255,255,0.22)', alignItems: 'center', justifyContent: 'center' },
  stop: { width: 12, height: 12, borderRadius: 2.5, backgroundColor: '#fff' },
  more: { borderRadius: R.pill, backgroundColor: 'rgba(255,255,255,0.22)', paddingHorizontal: 8, paddingVertical: 2, marginRight: 6 },
  clock: { fontFamily: F.monoSemi, fontSize: 15, lineHeight: 20 },
});
