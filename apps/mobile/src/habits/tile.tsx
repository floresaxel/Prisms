/** A habit as a pentagon you press: big on the Habits tab, small in a strip on My Day. */
import { memo, useContext, useEffect } from 'react';
import { useIsFocused } from '@react-navigation/native';
import { StyleSheet, View } from 'react-native';
import Animated, { cancelAnimation, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withSequence, withSpring, withTiming } from 'react-native-reanimated';

import type { IsoDate } from '@prisms/core';
import type { BoardEntry } from '@prisms/ui/model/use-habit-board';

import { Triangle } from '../tasks/row';
import { C, hexOf } from '../theme';
import { Press } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Pent } from '../ui/marks';
import { PageShown } from '../ui/page';
import { Txt } from '../ui/text';
import { metByClock, standText, streakText } from './logic';

/** Whether its pentagon runs the clock (a practice, a time goal) instead of checking it off. */
export const isTimed = (e: BoardEntry): boolean => e.kind !== 'habit' || e.target !== null;

interface TileProps {
  entry: BoardEntry;
  today: IsoDate;
  running: boolean;
  onPress: (e: BoardEntry) => void;
  onOpen: (e: BoardEntry) => void;
}

/** The pentagon itself, with the play badge of a timed one. */
export function HabitPent({ entry: e, running, size, onPress, onLongPress }: { entry: BoardEntry; running: boolean; size: number; onPress: () => void; onLongPress?: () => void }) {
  const scale = useSharedValue(1);
  const glow = useSharedValue(1);
  const still = useReducedMotion();
  // the pages and tabs you have been to stay mounted: only the one on screen has a frame to spend on this
  const onPage = useContext(PageShown);
  const onScreen = useIsFocused();
  const pulsing = running && !still && onPage && onScreen;
  const pop = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  const live = useAnimatedStyle(() => ({ opacity: glow.value }));
  useEffect(() => {
    if (pulsing) glow.value = withRepeat(withSequence(withTiming(0.45, { duration: 900 }), withTiming(1, { duration: 900 })), -1);
    else {
      cancelAnimation(glow);
      glow.value = withTiming(1, { duration: 150 });
    }
  }, [pulsing, glow]);
  const timed = isTimed(e);
  const hex = hexOf(e.hex);
  const badge = Math.max(22, size * 0.33);
  return (
    <Press
      dim={0.85}
      onPress={() => {
        if (!timed) scale.value = withSequence(withTiming(1.12, { duration: 110 }), withSpring(1, { damping: 9, stiffness: 240 }));
        onPress();
      }}
      onLongPress={onLongPress && (() => (haptic.bump(), onLongPress()))}
      accessibilityLabel={`${e.view.habit.title}: ${timed ? (running ? 'stop the timer' : 'start the timer') : e.met ? 'done' : 'mark it done'}`}
      accessibilityState={{ checked: e.met }}
      testID={`habit-check-${e.id}`}
    >
      <Animated.View style={pop}>
        <Pent state={e.met ? 1 : Math.min(0.96, e.progress)} hex={hex} size={size} />
      </Animated.View>
      {timed && (
        <Animated.View style={[s.badge, { width: badge, height: badge, borderRadius: badge / 2 }, running && s.badgeOn, live]}>
          {running ? <View style={[s.stop, { width: badge * 0.3, height: badge * 0.3 }]} /> : <Triangle size={badge * 0.28} color="#fff" />}
        </Animated.View>
      )}
    </Press>
  );
}

export const HabitTile = memo(function HabitTile({ entry: e, today, running, onPress, onOpen }: TileProps) {
  const streak = streakText(e.view.streak.current, e.mode);
  return (
    <View style={s.tile} testID={`habit-${e.id}`}>
      <HabitPent entry={e} running={running} size={92} onPress={() => onPress(e)} onLongPress={() => onOpen(e)} />
      <Press style={s.words} dim={0.6} onPress={() => onOpen(e)} accessibilityLabel={`Open ${e.view.habit.title}`} testID={`habit-open-${e.id}`}>
        <Txt v="bodyMedium" center numberOfLines={2}>
          {e.view.habit.title}
        </Txt>
        <Txt v="small" center color={e.met ? C.green : C.dim} numberOfLines={1}>
          {standText(e, today)}
        </Txt>
        {streak !== null && (
          <Txt v="small" center color={C.faint} numberOfLines={1}>
            {streak}
          </Txt>
        )}
      </Press>
    </View>
  );
});

/** One of the row on My Day: the pentagon, and its name under it. */
export const HabitChipTile = memo(function HabitChipTile({ entry: e, today, running, onPress, onOpen }: TileProps) {
  return (
    <View style={s.small} testID={`day-habit-${e.id}`}>
      <HabitPent entry={e} running={running} size={46} onPress={() => onPress(e)} onLongPress={() => onOpen(e)} />
      <Press style={s.smallWords} dim={0.6} onPress={() => onOpen(e)} accessibilityLabel={`Open ${e.view.habit.title}`}>
        <Txt v="smallMedium" color={C.ink} center numberOfLines={2}>
          {e.view.habit.title}
        </Txt>
        <Txt v="tiny" center numberOfLines={1} color={e.met ? C.green : C.faint}>
          {metByClock(e, today) || e.met ? 'Done' : standText(e, today)}
        </Txt>
      </Press>
    </View>
  );
});

const s = StyleSheet.create({
  tile: { width: '50%', alignItems: 'center', gap: 8, paddingVertical: 12, paddingHorizontal: 6 },
  words: { alignSelf: 'stretch', alignItems: 'center', gap: 1, paddingBottom: 4 },
  small: { width: 88, alignItems: 'center', gap: 5 },
  smallWords: { alignSelf: 'stretch', gap: 0 },
  badge: { position: 'absolute', right: -5, bottom: -3, alignItems: 'center', justifyContent: 'center', backgroundColor: C.ink, borderWidth: 2.5, borderColor: C.bg },
  badgeOn: { backgroundColor: C.door },
  stop: { borderRadius: 2, backgroundColor: '#fff' },
});
