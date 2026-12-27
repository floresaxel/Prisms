/**
 * What comes up over a screen: sheets from below, and the short messages above
 * the dock. One host draws them all, last opened on top, so a sheet can open
 * another (a task's sheet opens the date sheet) and "back" closes just the top.
 *
 *   openSheet((p) => <TaskSheet {...p} id={id} />)
 *
 * The component draws `<Sheet {...p}>…</Sheet>` as its frame.
 */
import { createContext, Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AccessibilityInfo, BackHandler, Keyboard, Platform, ScrollView, StyleSheet, TextInput, useWindowDimensions, View, type StyleProp, type ViewStyle } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import { LinearGradient } from 'expo-linear-gradient';
import Animated, { Easing, FadeInDown, FadeOutDown, interpolate, runOnJS, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { withAlpha } from '../color';
import { tidySoon } from '../lib/tidy';
import { C, GUTTER, R, SHADOW } from '../theme';
import { Boundary } from './boundary';
import { IconBtn, Press } from './controls';
import { Ic, type IconName } from './icon';
import { LEAVING_MS, screenMoves } from './moving';
import { Txt } from './text';

// ── the store ────────────────────────────────────────────────────────────────

export interface SheetHandle {
  /** Called by the frame once its way out has finished. */
  onClosed: () => void;
}

interface OpenSheet {
  id: number;
  render: (p: SheetHandle) => ReactNode;
}

export interface ToastSpec {
  text: string;
  icon?: IconName;
  tone?: 'plain' | 'good' | 'bad';
  action?: { label: string; onPress: () => void };
  /** Milliseconds on screen. */
  ms?: number;
}

let nextId = 1;
let sheets: readonly OpenSheet[] = [];
let toast: (ToastSpec & { id: number }) | null = null;
const listeners = new Set<() => void>();
const changed = () => {
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

const closers = new Map<number, () => void>();

/** Open a sheet; returns the way to close it from outside. */
export function openSheet(render: (p: SheetHandle) => ReactNode): () => void {
  const id = nextId++;
  Keyboard.dismiss();
  sheets = [...sheets, { id, render }];
  screenMoves();
  changed();
  tidySoon();
  return () => closers.get(id)?.();
}

/** Close every sheet (before going to another page). */
export function closeSheets(): void {
  for (const { id } of [...sheets].reverse()) closers.get(id)?.();
}

export const anySheetOpen = (): boolean => sheets.length > 0;

export function showToast(spec: ToastSpec): void {
  toast = { ...spec, id: nextId++ };
  changed();
}

export function hideToast(): void {
  if (toast === null) return;
  toast = null;
  changed();
}

// ── the keyboard ─────────────────────────────────────────────────────────────

const IOS = Platform.OS === 'ios';
/** iOS says where the keyboard is going as it sets off, Android when it has got there. */
const COMES = IOS ? 'keyboardWillShow' : 'keyboardDidShow';
const GOES = IOS ? 'keyboardWillHide' : 'keyboardDidHide';

/** How much of the window's bottom the keyboard covers, animated. */
export function useKeyboardInset(): SharedValue<number> {
  const insets = useSafeAreaInsets();
  const inset = useSharedValue(0);
  const bottom = insets.bottom;
  useEffect(() => {
    // Android reports the keyboard's height above the navigation bar, iOS all of it
    const under = IOS ? 0 : bottom;
    // iOS says how long it takes too: what stands on the keyboard moves along with it
    const along = (ms: number) => ({ duration: IOS && ms > 0 ? ms : 170, easing: Easing.out(Easing.cubic) });
    const up = Keyboard.addListener(COMES, (e) => {
      inset.value = withTiming(e.endCoordinates.height + under, along(e.duration));
    });
    const down = Keyboard.addListener(GOES, (e) => {
      inset.value = withTiming(0, along(e.duration));
    });
    return () => {
      up.remove();
      down.remove();
    };
  }, [inset, bottom]);
  return inset;
}

export function useKeyboardShown(): boolean {
  const [shown, setShown] = useState(() => Keyboard.isVisible());
  useEffect(() => {
    const up = Keyboard.addListener(COMES, () => setShown(true));
    const down = Keyboard.addListener(GOES, () => setShown(false));
    return () => {
      up.remove();
      down.remove();
    };
  }, []);
  return shown;
}

// ── the sheet ────────────────────────────────────────────────────────────────

interface SheetApi {
  close: () => void;
  /** Put away without an answer: what a swipe, the backdrop, Back and the X do. */
  dismiss: () => void;
  scrollY: SharedValue<number>;
  native: ReturnType<typeof Gesture.Native>;
}
const SheetContext = createContext<SheetApi | null>(null);
const SheetIdContext = createContext(0);

/** Inside a sheet: `close()` slides it away. */
export function useSheet(): SheetApi {
  const api = useContext(SheetContext);
  if (!api) throw new Error('useSheet outside a Sheet');
  return api;
}

const IN = { duration: 300, easing: Easing.bezier(0.22, 0.9, 0.28, 1) };
const OUT = { duration: 210, easing: Easing.in(Easing.quad) };

export function Sheet({
  children,
  onClosed,
  label,
  tall = false,
  testID,
  onDismiss,
}: SheetHandle & {
  children: ReactNode;
  /** What a screen reader calls it. */
  label: string;
  /** Take the whole height even when the content is short (lists that filter). */
  tall?: boolean;
  testID?: string;
  /** Told when it is put away by a swipe, the backdrop, Back or its X (not by `close()`). */
  onDismiss?: () => void;
}) {
  const id = useContext(SheetIdContext);
  const insets = useSafeAreaInsets();
  const { height: windowH } = useWindowDimensions();
  const reduce = useReducedMotion();
  const keyboard = useKeyboardInset();
  // 1 = away below the screen, 0 = up; `drag` is the finger's own pull, in px
  const away = useSharedValue(1);
  const drag = useSharedValue(0);
  const bodyH = useSharedValue(windowH);
  const scrollY = useSharedValue(0);
  const closing = useRef(false);

  useEffect(() => {
    away.value = withTiming(0, reduce ? { duration: 1 } : IN);
  }, [away, reduce]);

  const close = useCallback(() => {
    if (closing.current) return;
    closing.current = true;
    screenMoves(LEAVING_MS);
    Keyboard.dismiss();
    away.value = withTiming(1, reduce ? { duration: 1 } : OUT, () => {
      runOnJS(onClosed)();
    });
  }, [away, onClosed, reduce]);

  const dismiss = useCallback(() => {
    if (closing.current) return;
    onDismiss?.();
    close();
  }, [close, onDismiss]);

  useEffect(() => {
    closers.set(id, close);
    return () => {
      closers.delete(id);
    };
  }, [id, close]);

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      // only the sheet on top answers
      if (sheets[sheets.length - 1]?.id !== id) return false;
      dismiss();
      return true;
    });
    return () => sub.remove();
  }, [dismiss, id]);

  const native = useMemo(() => Gesture.Native(), []);
  const armed = useSharedValue(false);
  const pan = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetY(12)
        .failOffsetX([-24, 24])
        .simultaneousWithExternalGesture(native)
        .onStart(() => {
          // pulling down only moves the sheet when its content is at the top
          armed.value = scrollY.value <= 1;
        })
        .onUpdate((e) => {
          if (armed.value) drag.value = Math.max(0, e.translationY);
        })
        .onEnd((e) => {
          if (!armed.value) return;
          if (drag.value > 130 || (e.velocityY > 900 && drag.value > 24)) runOnJS(dismiss)();
          else drag.value = withTiming(0, { duration: 180 });
        }),
    [native, scrollY, drag, armed, dismiss],
  );

  const frame = useAnimatedStyle(() => ({
    transform: [{ translateY: away.value * (bodyH.value + 40) + drag.value }],
    marginBottom: keyboard.value,
    maxHeight: windowH - insets.top - 14 - keyboard.value,
  }));
  const scrim = useAnimatedStyle(() => ({ opacity: (1 - away.value) * interpolate(drag.value, [0, 420], [1, 0.25], 'clamp') }));
  // the space under the last row: the navigation bar's, until the keyboard covers it
  const foot = useAnimatedStyle(() => ({ height: Math.max(12, insets.bottom + 10 - keyboard.value) }));

  const api = useMemo<SheetApi>(() => ({ close, dismiss, scrollY, native }), [close, dismiss, scrollY, native]);

  return (
    <SheetContext.Provider value={api}>
      <View style={StyleSheet.absoluteFill} accessibilityViewIsModal accessibilityLabel={label} onAccessibilityEscape={dismiss}>
        <Animated.View style={[StyleSheet.absoluteFill, s.scrim, scrim]}>
          <Press style={StyleSheet.absoluteFill} dim={1} onPress={dismiss} accessibilityLabel="Close" testID={testID && `${testID}-backdrop`} />
        </Animated.View>
        <View style={s.dockDown} pointerEvents="box-none">
          <GestureDetector gesture={pan}>
            <Animated.View
              testID={testID}
              style={[s.sheet, tall && { height: windowH - insets.top - 14 }, frame]}
              onLayout={(e) => {
                bodyH.value = e.nativeEvent.layout.height;
              }}
            >
              <View style={s.grabArea}>
                <View style={s.grab} />
              </View>
              <Boundary where={`sheet ${label}`} fill={false} leave={{ label: 'Close', onPress: close }}>
                {children}
              </Boundary>
              <Animated.View style={foot} />
            </Animated.View>
          </GestureDetector>
        </View>
      </View>
    </SheetContext.Provider>
  );
}

/** A sheet's name and its way out. */
export function SheetHead({ title, right, lead }: { title: string; right?: ReactNode; lead?: ReactNode }) {
  const { dismiss } = useSheet();
  return (
    <View style={s.head}>
      {lead}
      <Txt v="h1" style={s.headTitle} numberOfLines={2} accessibilityRole="header">
        {title}
      </Txt>
      {right}
      <IconBtn name="x" label="Close" onPress={dismiss} testID="sheet-close" style={s.headClose} />
    </View>
  );
}

/** The part of a sheet that scrolls; pulling it down from its top closes the sheet. */
export function SheetScroll({ children, style, testID }: { children: ReactNode; style?: StyleProp<ViewStyle>; testID?: string }) {
  const { scrollY, native } = useSheet();
  const id = useContext(SheetIdContext);
  const scroller = useRef<ScrollView>(null);
  useEffect(() => {
    if (!IOS) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // the keyboard has made the sheet shorter from below. Android's own scroll view then keeps the field in sight by itself
    const up = Keyboard.addListener('keyboardDidShow', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const field = TextInput.State.currentlyFocusedInput();
        const view = scroller.current as unknown as View | null;
        if (!field || !view || sheets[sheets.length - 1]?.id !== id) return;
        view.measureInWindow((_x, top, _w, height) =>
          field.measureInWindow((_fx, y, _fw, h) => {
            // of a long note, its first lines
            const under = y + Math.min(h, 110) + 12 - (top + height);
            if (under > 0) scroller.current?.scrollTo({ y: scrollY.value + under, animated: true });
          }),
        );
      }, 60);
    });
    return () => {
      clearTimeout(timer);
      up.remove();
    };
  }, [id, scrollY]);
  return (
    <GestureDetector gesture={native}>
      <ScrollView
        ref={scroller}
        testID={testID}
        style={s.scroll}
        contentContainerStyle={[s.scrollBody, style]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        overScrollMode="never"
        // pulled down at its top the sheet moves, not what is in it as well
        bounces={false}
        scrollEventThrottle={16}
        onScroll={(e) => {
          scrollY.value = e.nativeEvent.contentOffset.y;
        }}
      >
        {children}
      </ScrollView>
    </GestureDetector>
  );
}

/** Under the part that scrolls: a form's button, always in reach, also above the keyboard. */
export function SheetFoot({ children }: { children: ReactNode }) {
  return (
    <View style={s.sheetFoot}>
      <LinearGradient pointerEvents="none" colors={[withAlpha(C.bg, 0), C.bg]} style={s.sheetFade} />
      {children}
    </View>
  );
}

// ── the host ─────────────────────────────────────────────────────────────────

const removeSheet = (id: number) => {
  sheets = sheets.filter((x) => x.id !== id);
  changed();
  tidySoon();
};

/**
 * What lies behind the sheets. While one is open a screen reader passes it over.
 * (Never flattened away: coming and going, it would take every page apart.)
 */
export function Behind({ children }: { children: ReactNode }) {
  const covered = useSyncExternalStore(subscribe, anySheetOpen);
  return (
    <View style={s.behind} collapsable={false} importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'} accessibilityElementsHidden={covered}>
      {children}
    </View>
  );
}

/** Draws every open sheet and the current message. Mounted once, over the navigator. */
export function OverlayHost({ toastBottom }: { toastBottom: number }) {
  const open = useSyncExternalStore(subscribe, () => sheets);
  return (
    <>
      {open.map((o) => (
        <SheetIdContext.Provider key={o.id} value={o.id}>
          <Boundary where="sheet" quietly={() => removeSheet(o.id)}>
            <Fragment>{o.render({ onClosed: () => removeSheet(o.id) })}</Fragment>
          </Boundary>
        </SheetIdContext.Provider>
      ))}
      <ToastView bottom={toastBottom} raised={open.length > 0} />
    </>
  );
}

function ToastView({ bottom, raised }: { bottom: number; raised: boolean }) {
  const t = useSyncExternalStore(subscribe, () => toast);
  const keyboard = useKeyboardInset();
  const insets = useSafeAreaInsets();
  useEffect(() => {
    if (t === null) return;
    // Android reads a live region out by itself
    if (IOS) AccessibilityInfo.announceForAccessibility(t.text);
    const timer = setTimeout(() => {
      if (toast?.id === t.id) hideToast();
    }, t.ms ?? (t.action ? 6000 : 3200));
    return () => clearTimeout(timer);
  }, [t]);
  // over a sheet there is no dock to clear: sit at the bottom edge instead
  const rest = raised ? insets.bottom + 18 : bottom;
  const lift = useAnimatedStyle(() => ({ bottom: Math.max(rest, keyboard.value + 14) }));
  if (t === null) return null;
  const tint = t.tone === 'bad' ? '#ff9b9b' : t.tone === 'good' ? '#7fe0a3' : '#ffffff';
  return (
    <Animated.View style={[s.toastWrap, lift]} pointerEvents="box-none">
      <Animated.View key={t.id} entering={FadeInDown.duration(200)} exiting={FadeOutDown.duration(160)} style={s.toast} accessibilityLiveRegion="polite" testID="toast">
        {t.icon && <Ic name={t.icon} size={18} color={tint} weight={2.2} />}
        <Txt v="smallMedium" color="#fff" style={s.toastText} numberOfLines={3}>
          {t.text}
        </Txt>
        {t.action && (
          <Press
            hitSlop={14}
            testID="toast-action"
            accessibilityLabel={t.action.label}
            onPress={() => {
              const { action } = t;
              hideToast();
              action?.onPress();
            }}
          >
            <Txt v="smallMedium" color="#9dbbff">
              {t.action.label}
            </Txt>
          </Press>
        )}
      </Animated.View>
    </Animated.View>
  );
}

const s = StyleSheet.create({
  behind: { flex: 1 },
  scrim: { backgroundColor: C.scrim },
  dockDown: { ...StyleSheet.absoluteFillObject, justifyContent: 'flex-end' },
  sheet: { backgroundColor: C.bg, borderTopLeftRadius: R.xl, borderTopRightRadius: R.xl, overflow: 'hidden', ...SHADOW.sheet },
  grabArea: { alignItems: 'center', paddingTop: 9, paddingBottom: 5 },
  grab: { width: 38, height: 4.5, borderRadius: 3, backgroundColor: C.focus },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: GUTTER + 2, paddingRight: 8, paddingBottom: 6 },
  headTitle: { flex: 1 },
  headClose: { marginLeft: 2 },
  scroll: { flexGrow: 0, flexShrink: 1 },
  scrollBody: { paddingHorizontal: GUTTER, paddingTop: 4, paddingBottom: 12, gap: 14 },
  sheetFoot: { paddingHorizontal: GUTTER, paddingTop: 4, paddingBottom: 12 },
  sheetFade: { position: 'absolute', left: 0, right: 0, top: -24, height: 24 },
  toastWrap: { position: 'absolute', left: 16, right: 16, alignItems: 'center' },
  toast: { flexDirection: 'row', alignItems: 'center', gap: 11, minHeight: 46, maxWidth: 520, borderRadius: 23, paddingHorizontal: 18, paddingVertical: 11, backgroundColor: C.ink, ...SHADOW.float },
  toastText: { flexShrink: 1 },
});
