/** Cards, rows, headings and the other quiet structure of a screen. */
import type { ReactNode } from 'react';
import { Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';

import { withAlpha } from '../color';
import { C, GUTTER, R, SHADOW } from '../theme';
import { Press } from './controls';
import { Ic, type IconName } from './icon';
import { Txt } from './text';

export function Card({ children, style, testID }: { children: ReactNode; style?: StyleProp<ViewStyle>; testID?: string }) {
  return (
    <View style={[s.card, style]} testID={testID}>
      {children}
    </View>
  );
}

/** The line that heads a group of rows: its name, how many, and what can be done with it. */
export function SectionHead({
  title,
  count,
  right,
  onPress,
  open,
  lead,
  testID,
  style,
}: {
  title: string;
  count?: number | string;
  right?: ReactNode;
  onPress?: () => void;
  /** With `onPress`: whether what it heads is unfolded. */
  open?: boolean;
  lead?: ReactNode;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const body = (
    <>
      {lead}
      <Txt v="section" numberOfLines={1} style={s.shrink}>
        {title}
      </Txt>
      {count !== undefined && <Txt v="tiny">{String(count)}</Txt>}
      {open !== undefined && <Turn open={open} />}
      <View style={s.fill} />
    </>
  );
  return (
    <View style={[s.sectionHead, style]}>
      {onPress ? (
        <Press onPress={onPress} testID={testID} style={s.sectionPress} hitSlop={6} accessibilityState={{ expanded: open }} accessibilityLabel={title}>
          {body}
        </Press>
      ) : (
        <View style={s.sectionPress} testID={testID}>
          {body}
        </View>
      )}
      {right}
    </View>
  );
}

/** The chevron that points down while its section is open. */
export function Turn({ open, size = 15, color = C.faint }: { open: boolean; size?: number; color?: string }) {
  return (
    <View style={{ transform: [{ rotate: open ? '0deg' : '-90deg' }] }}>
      <Ic name="chevd" size={size} color={color} weight={2.2} />
    </View>
  );
}

/** Content that unfolds under the thing that was pressed. */
export function Unfold({ open, children, style }: { open: boolean; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  if (!open) return null;
  return (
    <Animated.View entering={FadeIn.duration(180)} exiting={FadeOut.duration(100)} layout={LinearTransition.duration(200)} style={style}>
      {children}
    </Animated.View>
  );
}

/** One setting or fact: its name on the left, its value on the right. */
export function FactRow({
  label,
  value,
  children,
  icon,
  onPress,
  testID,
  hint,
  last = false,
}: {
  label: string;
  value?: string;
  children?: ReactNode;
  icon?: IconName;
  onPress?: () => void;
  testID?: string;
  hint?: string;
  last?: boolean;
}) {
  const inner = (
    <>
      {icon && <Ic name={icon} size={19} color={C.dim} />}
      <View style={s.factText}>
        <Txt v="body" numberOfLines={2}>
          {label}
        </Txt>
        {hint && <Txt v="small">{hint}</Txt>}
      </View>
      {value !== undefined && (
        <Txt v="body" color={C.dim} numberOfLines={1} style={s.factValue}>
          {value}
        </Txt>
      )}
      {children}
      {onPress && <Ic name="chevr" size={16} color={C.faint} weight={2.2} />}
    </>
  );
  const style = [s.fact, !last && s.line];
  return onPress ? (
    <Press onPress={onPress} testID={testID} style={style} accessibilityLabel={value ? `${label}, ${value}` : label}>
      {inner}
    </Press>
  ) : (
    <View style={style} testID={testID}>
      {inner}
    </View>
  );
}

/** What a list says when there is nothing in it: why, and the one thing to do about it. */
export function Empty({ title, text, action, icon, testID }: { title?: string; text: string; action?: ReactNode; icon?: IconName; testID?: string }) {
  return (
    <View style={s.empty} testID={testID}>
      {icon && <Ic name={icon} size={30} color={C.faint} weight={1.6} />}
      {title && (
        <Txt v="h2" center>
          {title}
        </Txt>
      )}
      <Txt v="body" color={C.dim} center>
        {text}
      </Txt>
      {action}
    </View>
  );
}

/** Quiet bars while the first read has not come back yet. */
export function Skeleton({ rows = 4, testID }: { rows?: number; testID?: string }) {
  return (
    <View style={s.skeleton} testID={testID} accessibilityState={{ busy: true }}>
      {Array.from({ length: rows }, (_, i) => (
        <View key={i} style={s.skeletonRow}>
          <View style={s.skeletonDot} />
          <View style={[s.skeletonBar, { width: `${78 - ((i * 17) % 34)}%` }]} />
        </View>
      ))}
    </View>
  );
}

/** Android's three buttons are taller than its gesture bar. Text must not show between them, so a fade there ends early. */
export const behindButtons = (inset: number): number => (Platform.OS !== 'ios' && inset > 30 ? inset - 6 : 0);

/** How far from the bottom of the screen the dock floats. An iPhone's own margin there is mostly air already. */
export const dockGap = (inset: number): number => (Platform.OS === 'ios' && inset > 16 ? inset - 8 : Math.max(inset, 8) + 8);

/** The soft edge a list runs under (never a scrollbar, never a hard line). `solid` is how much of it, at the very edge, shows nothing. */
export function FadeEdge({ at, height = 26, solid = 0, color = C.bg, offset = 0 }: { at: 'top' | 'bottom'; height?: number; solid?: number; color?: string; offset?: number }) {
  const clear = withAlpha(color, 0);
  return (
    <LinearGradient
      pointerEvents="none"
      colors={at === 'top' ? [color, clear] : [clear, color]}
      locations={at === 'top' ? [solid / height, 1] : [0, 1 - solid / height]}
      style={[s.fade, { height }, at === 'top' ? { top: offset } : { bottom: offset }]}
    />
  );
}

/** Icons share their stroke, so plain dividers do too. */
export const Line = ({ inset = 0 }: { inset?: number }) => <View style={[s.divider, { marginLeft: inset }]} />;

/** A note in a tinted box: something to know before going on. */
export function Notice({ text, tone = 'blue', icon = 'info', action, testID }: { text: string; tone?: 'blue' | 'amber' | 'red'; icon?: IconName; action?: ReactNode; testID?: string }) {
  const [bg, fg] = tone === 'amber' ? [C.amberBg, '#8a4b05'] : tone === 'red' ? [C.redBg, '#a51d1d'] : [C.blueBg, C.accentPress];
  return (
    <View style={[s.notice, { backgroundColor: bg }]} testID={testID}>
      <View style={s.noticeIcon}>
        <Ic name={icon} size={18} color={fg} weight={2} />
      </View>
      <View style={s.noticeText}>
        <Txt v="small" color={fg}>
          {text}
        </Txt>
        {action}
      </View>
    </View>
  );
}

const s = StyleSheet.create({
  card: { backgroundColor: C.surface, borderRadius: R.lg, padding: 16, ...SHADOW.card },
  sectionHead: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36 },
  sectionPress: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 7, minHeight: 36 },
  shrink: { flexShrink: 1 },
  fill: { flex: 1 },
  fact: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 54, paddingVertical: 8 },
  line: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.border2 },
  factText: { flex: 1, gap: 1 },
  factValue: { maxWidth: '55%' },
  empty: { alignItems: 'center', gap: 12, paddingVertical: 36, paddingHorizontal: GUTTER + 6 },
  skeleton: { gap: 22, paddingVertical: 14 },
  skeletonRow: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  skeletonDot: { width: 24, height: 24, borderRadius: 8, backgroundColor: C.fill },
  skeletonBar: { height: 14, borderRadius: 7, backgroundColor: C.fill },
  fade: { position: 'absolute', left: 0, right: 0, zIndex: 4 },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: C.border2 },
  notice: { flexDirection: 'row', gap: 10, borderRadius: R.md, padding: 13 },
  noticeIcon: { paddingTop: 0.5 },
  noticeText: { flex: 1, gap: 8, alignItems: 'flex-start' },
});
