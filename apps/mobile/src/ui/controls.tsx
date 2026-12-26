/** Everything you press, pick or slide. */
import { useEffect, useRef, type ReactNode } from 'react';
import { AccessibilityInfo, ActivityIndicator, Platform, Pressable, StyleSheet, View, type PressableProps, type StyleProp, type ViewStyle } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { interpolateColor, runOnJS, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';

import { C, HIT, R, SHADOW } from '../theme';
import { haptic } from './haptics';
import { Ic, type IconName } from './icon';
import { screenIsMoving } from './moving';
import { Txt } from './text';

/**
 * For something pressable that has other pressable things in it. VoiceOver takes such
 * a one for a single thing and never gets to what is inside; with this it reads the
 * parts, and a double tap on one still presses the whole. (Android goes into it.)
 */
export const HOLDS_OTHERS = Platform.OS === 'ios' ? ({ accessible: false } as const) : null;

/** What every press goes through: one made while the screen still moves doesn't count. */
export function Touch({ onPress, onLongPress, ...rest }: PressableProps) {
  return (
    <Pressable
      {...rest}
      onPress={onPress && ((e) => { if (!screenIsMoving()) onPress(e); })}
      onLongPress={onLongPress && ((e) => { if (!screenIsMoving()) onLongPress(e); })}
    />
  );
}

/** A pressable that answers the finger: it dims while held. */
export function Press({
  style,
  children,
  dim = 0.55,
  ...rest
}: Omit<PressableProps, 'style' | 'children'> & { style?: StyleProp<ViewStyle>; children?: ReactNode; dim?: number }) {
  return (
    <Touch accessibilityRole="button" {...rest} style={({ pressed }) => [style, pressed && { opacity: dim }, rest.disabled === true && { opacity: 0.4 }]}>
      {children}
    </Touch>
  );
}

type BtnKind = 'primary' | 'ink' | 'soft' | 'plain' | 'danger';

const BTN: Record<BtnKind, { bg: string; fg: string }> = {
  primary: { bg: C.accent, fg: '#fff' },
  ink: { bg: C.ink, fg: '#fff' },
  soft: { bg: C.fill, fg: C.ink },
  plain: { bg: 'transparent', fg: C.accent },
  danger: { bg: C.redBg, fg: C.red },
};

export function Btn({
  title,
  icon,
  kind = 'soft',
  small = false,
  wide = false,
  busy = false,
  disabled,
  faded = false,
  onPress,
  testID,
  style,
}: {
  title: string;
  icon?: IconName;
  kind?: BtnKind;
  small?: boolean;
  /** Fill the row it is in. */
  wide?: boolean;
  busy?: boolean;
  disabled?: boolean;
  /** Not ready yet, but pressing it says what is missing. */
  faded?: boolean;
  onPress: () => void;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { bg, fg } = BTN[kind];
  return (
    <Press
      onPress={onPress}
      disabled={disabled === true || busy}
      testID={testID}
      accessibilityLabel={title}
      hitSlop={small ? 6 : 0}
      style={[s.btn, small && s.btnSmall, wide && s.grow, { backgroundColor: bg }, kind === 'plain' && s.btnPlain, faded && !busy && s.faded, style]}
    >
      {busy ? <ActivityIndicator size="small" color={fg} /> : icon && <Ic name={icon} size={small ? 16 : 18} color={fg} weight={2.1} />}
      <Txt v={small ? 'smallMedium' : 'bodyMedium'} color={fg} numberOfLines={1}>
        {title}
      </Txt>
    </Press>
  );
}

export function IconBtn({
  name,
  label,
  onPress,
  onLongPress,
  size = 22,
  color = C.dim,
  filled = false,
  disabled,
  testID,
  style,
}: {
  name: IconName;
  label: string;
  onPress: () => void;
  onLongPress?: () => void;
  size?: number;
  color?: string;
  filled?: boolean;
  disabled?: boolean;
  testID?: string;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <Press onPress={onPress} onLongPress={onLongPress} disabled={disabled} testID={testID} accessibilityLabel={label} style={[s.iconBtn, filled && s.iconBtnFilled, style]}>
      <Ic name={name} size={size} color={color} />
    </Press>
  );
}

/** A pill you tap to pick, or that opens a choice (`more`). */
export function Chip({
  label,
  icon,
  lead,
  on = false,
  more = false,
  onPress,
  onClear,
  testID,
  tint,
}: {
  label: string;
  icon?: IconName;
  lead?: ReactNode;
  on?: boolean;
  more?: boolean;
  onPress?: () => void;
  onClear?: () => void;
  testID?: string;
  /** Background and text colour of a picked chip (blue by default). */
  tint?: { bg: string; fg: string };
}) {
  const fg = on ? (tint?.fg ?? C.accent) : C.ink;
  return (
    <Press onPress={onPress} testID={testID} accessibilityLabel={label} accessibilityState={{ selected: on }} {...(onClear && HOLDS_OTHERS)} hitSlop={5} style={[s.chip, on && { backgroundColor: tint?.bg ?? C.blueBg }]}>
      {lead}
      {icon && <Ic name={icon} size={16} color={on ? fg : C.dim} weight={2} />}
      <Txt v="smallMedium" color={fg} numberOfLines={1} style={s.shrink}>
        {label}
      </Txt>
      {more && <Ic name="chevd" size={14} color={on ? fg : C.dim} weight={2.2} />}
      {onClear && (
        <Press onPress={onClear} hitSlop={10} accessibilityLabel={`Clear ${label}`} testID={testID && `${testID}-clear`}>
          <Ic name="x" size={14} color={fg} weight={2.2} />
        </Press>
      )}
    </Press>
  );
}

/** Two to five choices, one picked: the white pill slides to it. With more than three, large text stays near its usual size so that none is cut. */
export function Segmented<V extends string>({
  options,
  value,
  onChange,
  testID,
}: {
  options: readonly { value: V; label: string }[];
  value: V;
  onChange: (v: V) => void;
  testID?: string;
}) {
  const at = Math.max(0, options.findIndex((o) => o.value === value));
  const width = useSharedValue(0);
  const x = useSharedValue(at);
  useEffect(() => {
    x.value = withSpring(at, { damping: 26, stiffness: 320, mass: 0.8 });
  }, [at, x]);
  const n = options.length;
  const knob = useAnimatedStyle(() => ({ width: width.value / n, transform: [{ translateX: (x.value * width.value) / n }] }));
  return (
    <View style={s.seg} testID={testID} accessibilityRole="radiogroup">
      <View
        style={s.segTrack}
        onLayout={(e) => {
          width.value = e.nativeEvent.layout.width;
        }}
      >
        <Animated.View style={[s.segKnob, knob]} />
        {options.map((o) => (
          <Touch
            key={o.value}
            style={[s.segItem, n > 3 && s.segTight]}
            accessibilityRole="radio"
            accessibilityState={{ selected: o.value === value }}
            accessibilityLabel={o.label}
            testID={testID && `${testID}-${o.value}`}
            onPress={() => {
              if (o.value === value) return;
              haptic.tick();
              onChange(o.value);
            }}
          >
            <Txt v="smallMedium" color={o.value === value ? C.ink : C.dim} numberOfLines={1} {...(n > 3 && { maxFontSizeMultiplier: 1.1 })}>
              {o.label}
            </Txt>
          </Touch>
        ))}
      </View>
    </View>
  );
}

export function Toggle({ value, onChange, label, testID }: { value: boolean; onChange: (v: boolean) => void; label: string; testID?: string }) {
  const at = useSharedValue(value ? 1 : 0);
  useEffect(() => {
    at.value = withTiming(value ? 1 : 0, { duration: 160 });
  }, [value, at]);
  const track = useAnimatedStyle(() => ({ backgroundColor: interpolateColor(at.value, [0, 1], [C.focus, C.accent]) }));
  const knob = useAnimatedStyle(() => ({ transform: [{ translateX: at.value * 20 }] }));
  return (
    <Touch
      onPress={() => {
        haptic.tick();
        onChange(!value);
      }}
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      accessibilityLabel={label}
      testID={testID}
      hitSlop={10}
    >
      <Animated.View style={[s.toggle, track]}>
        <Animated.View style={[s.toggleKnob, knob]} />
      </Animated.View>
    </Touch>
  );
}

/** − value +, for amounts that move in steps. */
export function Stepper({
  text,
  onStep,
  canDown = true,
  canUp = true,
  testID,
  label,
}: {
  text: string;
  onStep: (dir: 1 | -1) => void;
  canDown?: boolean;
  canUp?: boolean;
  testID?: string;
  label: string;
}) {
  return (
    <View style={s.stepper} accessibilityLabel={`${label}: ${text}`}>
      <Press onPress={() => (haptic.tick(), onStep(-1))} disabled={!canDown} style={s.stepBtn} accessibilityLabel={`Less: ${label}`} testID={testID && `${testID}-less`}>
        <Txt v="h2" color={C.dim}>
          −
        </Txt>
      </Press>
      <Txt v="bodyMedium" style={s.stepText} center testID={testID}>
        {text}
      </Txt>
      <Press onPress={() => (haptic.tick(), onStep(1))} disabled={!canUp} style={s.stepBtn} accessibilityLabel={`More: ${label}`} testID={testID && `${testID}-more`}>
        <Txt v="h2" color={C.dim}>
          +
        </Txt>
      </Press>
    </View>
  );
}

const KNOB = 28;

/** A slider that clicks through its steps. The whole track takes the finger. */
export function Slider({
  min,
  max,
  step,
  value,
  onChange,
  color = C.accent,
  label,
  testID,
}: {
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (v: number) => void;
  color?: string;
  label: string;
  testID?: string;
}) {
  const width = useSharedValue(1);
  const frac = useSharedValue((value - min) / (max - min));
  const last = useRef(value);
  last.current = value;
  useEffect(() => {
    frac.value = withTiming((value - min) / (max - min), { duration: 110 });
  }, [value, min, max, frac]);

  const pick = (f: number) => {
    const raw = min + Math.min(1, Math.max(0, f)) * (max - min);
    const v = Math.round((min + Math.round((raw - min) / step) * step) * 1000) / 1000;
    if (v === last.current) return;
    last.current = v;
    haptic.tick();
    onChange(v);
  };

  const at = (x: number) => {
    'worklet';
    return (x - KNOB / 2) / Math.max(1, width.value - KNOB);
  };
  const pan = Gesture.Pan()
    .activeOffsetX([-6, 6])
    .failOffsetY([-14, 14])
    .onUpdate((e) => {
      runOnJS(pick)(at(e.x));
    });
  const tap = Gesture.Tap().onEnd((e) => {
    runOnJS(pick)(at(e.x));
  });
  const fill = useAnimatedStyle(() => ({ width: KNOB + frac.value * (width.value - KNOB) }));
  const knob = useAnimatedStyle(() => ({ transform: [{ translateX: frac.value * (width.value - KNOB) }] }));
  return (
    <GestureDetector gesture={Gesture.Race(pan, tap)}>
      <View
        style={s.slider}
        testID={testID}
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        // Android takes whole numbers only, and stops the app over a fraction: count the steps, say the value
        accessibilityValue={{ min: 0, max: Math.round((max - min) / step), now: Math.round((value - min) / step), text: String(value) }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => onChange(Math.min(max, Math.max(min, Math.round((value + (e.nativeEvent.actionName === 'increment' ? step : -step)) * 1000) / 1000)))}
        onLayout={(e) => {
          width.value = e.nativeEvent.layout.width;
        }}
      >
        <View style={s.sliderTrack} />
        <Animated.View style={[s.sliderFill, { backgroundColor: color }, fill]} />
        <Animated.View style={[s.sliderKnob, knob]} />
      </View>
    </GestureDetector>
  );
}

/** A labelled box for text the app is waiting for (sign-in, a name). */
/** The white box a text input sits in. With `say`, what is wrong with it stands under it. */
export function FieldBox({ children, error = false, say, style }: { children: ReactNode; error?: boolean; say?: string | null; style?: StyleProp<ViewStyle> }) {
  useEffect(() => {
    if (say && Platform.OS === 'ios') AccessibilityInfo.announceForAccessibility(say);
  }, [say]);
  const box = <View style={[s.field, (error || !!say) && { borderColor: C.red }, style]}>{children}</View>;
  if (say === undefined) return box;
  return (
    <View style={s.said}>
      {box}
      {say !== null && (
        <Txt v="small" color={C.red} style={s.saying} accessibilityLiveRegion="polite">
          {say}
        </Txt>
      )}
    </View>
  );
}

export function Bar({ fill, color = C.accent, height = 6 }: { fill: number; color?: string; height?: number }) {
  const pct = `${Math.min(100, Math.max(0, fill * 100))}%` as const;
  return (
    <View style={{ height, borderRadius: height, backgroundColor: C.fill, overflow: 'hidden', alignSelf: 'stretch' }}>
      <View style={{ width: pct, height, borderRadius: height, backgroundColor: color }} />
    </View>
  );
}

const s = StyleSheet.create({
  btn: { minHeight: 46, borderRadius: R.pill, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 },
  btnSmall: { minHeight: 36, paddingHorizontal: 14, gap: 6 },
  btnPlain: { paddingHorizontal: 10 },
  faded: { opacity: 0.45 },
  said: { gap: 6 },
  saying: { paddingHorizontal: 4 },
  grow: { flex: 1 },
  shrink: { flexShrink: 1 },
  iconBtn: { width: HIT, height: HIT, borderRadius: HIT / 2, alignItems: 'center', justifyContent: 'center' },
  iconBtnFilled: { backgroundColor: C.fill },
  chip: { minHeight: 34, maxWidth: '100%', borderRadius: R.pill, paddingHorizontal: 13, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: C.fill },
  seg: { borderRadius: R.pill, backgroundColor: C.fill, padding: 3 },
  segTrack: { flexDirection: 'row' },
  segKnob: { position: 'absolute', top: 0, bottom: 0, left: 0, borderRadius: R.pill, backgroundColor: C.surface, ...SHADOW.card },
  segItem: { flex: 1, height: 34, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  segTight: { paddingHorizontal: 2 },
  toggle: { width: 50, height: 30, borderRadius: 15, padding: 3 },
  toggleKnob: { width: 24, height: 24, borderRadius: 12, backgroundColor: '#fff', ...SHADOW.card },
  stepper: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: C.fill, borderRadius: R.pill },
  stepBtn: { width: 44, height: 40, alignItems: 'center', justifyContent: 'center' },
  stepText: { minWidth: 58 },
  slider: { height: HIT, justifyContent: 'center' },
  sliderTrack: { position: 'absolute', left: 0, right: 0, height: 10, borderRadius: 5, backgroundColor: C.fill },
  sliderFill: { position: 'absolute', left: 0, height: 10, borderRadius: 5 },
  sliderKnob: { position: 'absolute', left: 0, width: KNOB, height: KNOB, borderRadius: KNOB / 2, backgroundColor: '#fff', ...SHADOW.float },
  field: { minHeight: 52, borderRadius: R.md, borderWidth: 1, borderColor: C.border, backgroundColor: C.surface, paddingHorizontal: 16, justifyContent: 'center' },
});
