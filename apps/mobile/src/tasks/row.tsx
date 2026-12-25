/**
 * One task in a list. The pentagon in its vision's colour finishes it, the row
 * opens it, the triangle starts the clock on it.
 */
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSequence, withSpring, withTiming } from 'react-native-reanimated';

import type { Node } from '@prisms/core';

import { mix } from '../color';
import { C, GUTTER } from '../theme';
import { Press } from '../ui/controls';
import { haptic } from '../ui/haptics';
import { Ic } from '../ui/icon';
import { Pent } from '../ui/marks';
import { Txt } from '../ui/text';

export interface TaskRowProps {
  task: Node;
  hex: string;
  /** 0…1, how far along it is. */
  fill: number;
  /** The line under the title. */
  sub: string;
  /** Shown in red ahead of `sub`: late, or what it is waiting for. */
  warn?: string;
  /** At the right: when it is planned, or how long it takes. */
  side?: string;
  /** Its steps, when it has any. */
  stepsDone?: number;
  stepsOf?: number;
  done?: boolean;
  blocked?: boolean;
  running?: boolean;
  pinned?: boolean;
  onCheck: (task: Node) => void;
  onOpen: (task: Node) => void;
  onPlay?: (task: Node) => void;
  onMore?: (task: Node) => void;
  last?: boolean;
  testID?: string;
}

/** Long enough to see the pentagon fill before the row goes. */
const LEAVE_MS = 340;

export const TaskRow = memo(function TaskRow({ task, hex, fill, sub, warn, side, stepsDone = 0, stepsOf = 0, done = false, blocked = false, running = false, pinned = false, onCheck, onOpen, onPlay, onMore, testID }: TaskRowProps) {
  return (
    <View style={s.row} testID={testID ?? `task-${task.id}`}>
      <CheckPent task={task} hex={hex} fill={fill} done={done} disabled={blocked} onCheck={onCheck} />
      <Press style={s.body} dim={0.6} onPress={() => onOpen(task)} onLongPress={onMore && (() => (haptic.bump(), onMore(task)))} accessibilityLabel={task.title} accessibilityHint="Opens it" testID={`open-${task.id}`}>
        <View style={s.words}>
          <View style={s.titleLine}>
            {pinned && <Ic name="pinned" size={13} color={C.faint} weight={2} />}
            <Txt v="bodyMedium" numberOfLines={2} style={s.shrink} color={done ? C.dim : blocked ? C.dim : C.ink}>
              {task.title}
            </Txt>
          </View>
          <Sub sub={sub} warn={warn} stepsDone={stepsDone} stepsOf={stepsOf} />
        </View>
        {side !== undefined && (
          // without a play button after it, it ends where the page's text does
          <Txt v="small" color={C.dim} style={!onPlay || done ? s.last : undefined}>
            {side}
          </Txt>
        )}
      </Press>
      {onPlay && !done && <PlayBtn running={running} forced={blocked} onPress={() => onPlay(task)} testID={`play-${task.id}`} label={running ? 'Stop the timer' : blocked ? 'Start anyway' : 'Start the timer'} />}
    </View>
  );
});

function Sub({ sub, warn, stepsDone, stepsOf }: { sub: string; warn?: string; stepsDone: number; stepsOf: number }) {
  if (sub === '' && !warn && stepsOf === 0) return null;
  return (
    <View style={s.titleLine}>
      {(warn !== undefined || sub !== '') && (
        <Txt v="small" numberOfLines={1} style={s.shrink}>
          {warn && (
            <Txt v="small" color={C.red}>
              {warn}
              {sub !== '' ? ' · ' : ''}
            </Txt>
          )}
          {sub}
        </Txt>
      )}
      {stepsOf > 0 && (
        <View style={s.steps}>
          <Ic name="tasklist" size={13} color={C.faint} weight={2} />
          <Txt v="small" color={C.faint}>
            {stepsDone}/{stepsOf}
          </Txt>
        </View>
      )}
    </View>
  );
}

/** Press to finish: it fills, ticks, and a moment later the task is done. */
export function CheckPent({ task, hex, fill, done, disabled = false, onCheck, size = 25 }: { task: Node; hex: string; fill: number; done: boolean; disabled?: boolean; onCheck: (task: Node) => void; size?: number }) {
  const [pressed, setPressed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  // the answer is in (or the same row now shows another state): follow the data again
  useEffect(() => setPressed(false), [done, task.id]);
  const shown = pressed ? !done : done;
  const mark = <Pent state={shown ? 1 : fill} hex={shown && !done ? hex : done ? mix(hex, 0.75) : hex} size={size} />;
  return (
    <Press
      style={s.check}
      dim={0.8}
      disabled={disabled}
      accessibilityRole="checkbox"
      accessibilityState={{ checked: done, disabled }}
      accessibilityLabel={done ? `Reopen ${task.title}` : `Finish ${task.title}`}
      testID={`check-${task.id}`}
      onPress={() => {
        if (pressed) return;
        setPressed(true);
        timer.current = setTimeout(() => {
          onCheck(task);
          // a check that opens a question instead (an unassigned one) goes back to empty
          timer.current = setTimeout(() => setPressed(false), 900);
        }, LEAVE_MS);
      }}
    >
      {pressed ? <Pop>{mark}</Pop> : mark}
    </Press>
  );
}

/** Swells and settles once, as it appears. Only what was pressed carries an animation, not every row of a list. */
function Pop({ children }: { children: ReactNode }) {
  const scale = useSharedValue(1);
  const pop = useAnimatedStyle(() => ({ transform: [{ scale: scale.value }] }));
  useEffect(() => {
    scale.value = withSequence(withTiming(1.22, { duration: 110 }), withSpring(1, { damping: 9, stiffness: 260 }));
  }, [scale]);
  return <Animated.View style={pop}>{children}</Animated.View>;
}

export function PlayBtn({ running, forced = false, onPress, label, testID }: { running: boolean; forced?: boolean; onPress: () => void; label: string; testID?: string }) {
  return (
    <Press style={s.playHit} onPress={onPress} accessibilityLabel={label} testID={testID}>
      <View style={[s.play, running && { backgroundColor: C.door }, forced && !running && { backgroundColor: C.redBg }]}>
        {running ? <View style={s.stop} /> : <Triangle color={forced ? C.red : C.ink} />}
      </View>
    </Press>
  );
}

/** A solid play triangle, set so it looks centred in a circle. */
export function Triangle({ size = 9, color = C.ink }: { size?: number; color?: string }) {
  return <View style={{ marginLeft: size * 0.28, width: 0, height: 0, borderTopWidth: size * 0.62, borderBottomWidth: size * 0.62, borderLeftWidth: size, borderTopColor: 'transparent', borderBottomColor: 'transparent', borderLeftColor: color }} />;
}

/** The quiet "+ something" line that ends a list. */
export function AddRow({ label, onPress, testID, icon }: { label: string; onPress: () => void; testID?: string; icon?: ReactNode }) {
  return (
    <Press style={s.row} onPress={onPress} testID={testID} accessibilityLabel={label}>
      <View style={s.check}>{icon ?? <Ic name="plus" size={20} color={C.dim} weight={2} />}</View>
      <Txt v="body" color={C.dim}>
        {label}
      </Txt>
    </Press>
  );
}

const s = StyleSheet.create({
  // the pentagon's 44 dp target starts left of the text margin, so the mark itself lines up with it
  row: { flexDirection: 'row', alignItems: 'center', minHeight: 60, marginLeft: -(GUTTER - 10), marginRight: -8 },
  check: { width: 46, height: 54, alignItems: 'center', justifyContent: 'center' },
  body: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9, paddingLeft: 3, minHeight: 58 },
  words: { flex: 1, gap: 2 },
  titleLine: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  shrink: { flexShrink: 1 },
  steps: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  last: { marginRight: 8 },
  playHit: { width: 48, height: 54, alignItems: 'center', justifyContent: 'center' },
  play: { width: 32, height: 32, borderRadius: 16, backgroundColor: C.fill, alignItems: 'center', justifyContent: 'center' },
  stop: { width: 10, height: 10, borderRadius: 2, backgroundColor: '#fff' },
});
