/**
 * A screen's frame: its large name, the text tabs of its pages, and the pages
 * themselves, side by side, moved between with a swipe or a tap.
 */
import { Children, createContext, isValidElement, memo, startTransition, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { FlatList, InteractionManager, ScrollView, StyleSheet, useWindowDimensions, View, type LayoutChangeEvent, type RefreshControlProps, type StyleProp, type ViewStyle } from 'react-native';
import Animated, { interpolateColor, LinearTransition, runOnJS, useAnimatedRef, useAnimatedScrollHandler, useAnimatedStyle, useSharedValue, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { PrismsDataLater } from '@prisms/ui';

import { C, F, GUTTER, T } from '../theme';
import { IconBtn, Touch } from './controls';
import { haptic } from './haptics';
import { behindButtons, FadeEdge } from './layout';
import { MAX_SCALE, Txt } from './text';

/**
 * For a page that can be written on: on an iPhone it makes room for the keyboard
 * and brings what is written into view, and pulling the page down puts the keyboard
 * away (there is no Back to do it with). Android does the first by itself.
 */
const WRITABLE = { automaticallyAdjustKeyboardInsets: true, keyboardDismissMode: 'interactive' } as const;

/** How much of the bottom the dock (and the timer above it) covers: lists end above it. */
export const DockSpace = createContext(0);
export const useDockSpace = (): number => useContext(DockSpace);

/** What sits at the top right of every main screen (the account bubble), given by the shell. */
export const HeadRight = createContext<ReactNode>(null);

/** What floats at the bottom of a page that covers the dock (the running timer), and how much it covers. */
export const PushedFoot = createContext<{ node: ReactNode; height: number }>({ node: null, height: 0 });

export function ScreenTitle({ title, dim, right }: { title: string; dim?: string; right?: ReactNode }) {
  const insets = useSafeAreaInsets();
  const account = useContext(HeadRight);
  return (
    <View style={[s.head, { paddingTop: insets.top + 8 }]}>
      <Txt v="title" style={s.grow} numberOfLines={1} accessibilityRole="header" testID="screen-title">
        {title}
        {dim !== undefined && <Txt v="title" color={C.faint}>{` ${dim}`}</Txt>}
      </Txt>
      {right}
      {account}
    </View>
  );
}

/** Words you switch pages with; the one you are on is dark. */
export function TextTabs({ labels, index, x, onIndex, right, testID }: { labels: readonly string[]; index: number; x: SharedValue<number>; onIndex: (i: number) => void; right?: ReactNode; testID?: string }) {
  return (
    <View style={s.tabs}>
      <View style={s.tabWords} accessibilityRole="tablist">
        {labels.map((label, i) => (
          <TabWord key={label} label={label} at={i} on={i === index} x={x} onPress={() => onIndex(i)} testID={testID && `${testID}-${i}`} />
        ))}
      </View>
      {right}
    </View>
  );
}

function TabWord({ label, at, on, x, onPress, testID }: { label: string; at: number; on: boolean; x: SharedValue<number>; onPress: () => void; testID?: string }) {
  const tint = useAnimatedStyle(() => ({ color: interpolateColor(Math.min(1, Math.abs(x.value - at)), [0, 1], [C.ink, C.faint]) }));
  return (
    <Touch onPress={onPress} hitSlop={8} style={s.tab} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={label} testID={testID ?? `page-${label.toLowerCase().replace(/\W+/g, '-')}`}>
      <Animated.Text maxFontSizeMultiplier={MAX_SCALE} style={[T.h2, s.tabText, tint]} numberOfLines={1}>
        {label}
      </Animated.Text>
    </Touch>
  );
}

/** Whether the page this is on is the one being looked at (of its own screen: the screen may be covered). */
export const PageShown = createContext(true);
/** Between drawing one of the other pages and the next: a list being scrolled meanwhile must not notice. */
const NEXT_PAGE_MS = 300;

export interface PageSpec {
  key: string;
  label: string;
  render: () => ReactElement;
}

/** Two descriptions of the same thing with the same details: what was drawn for the one still stands for the other. */
function same(a: ReactElement, b: ReactElement): boolean {
  if (a === b) return true;
  if (a.type !== b.type || a.key !== b.key) return false;
  const p = a.props as Record<string, unknown>;
  const q = b.props as Record<string, unknown>;
  const names = Object.keys(p);
  return names.length === Object.keys(q).length && names.every((n) => Object.is(p[n], q[n]) || (isValidElement(p[n]) && isValidElement(q[n]) && same(p[n], q[n])));
}

/** One page of a screen. It is drawn again when what it shows changes, not because the screen around it was. */
const Page = memo(
  function Page({ shown, children }: { shown: boolean; children: ReactElement }) {
    return (
      <PageShown.Provider value={shown}>
        <PrismsDataLater on={!shown}>{children}</PrismsDataLater>
      </PageShown.Provider>
    );
  },
  (a, b) => a.shown === b.shown && same(a.children, b.children),
);

/** A screen of one or more swipeable pages. */
export function PagedScreen({
  title,
  dim,
  right,
  pages,
  page,
  onPage,
  tabsRight,
  testID,
}: {
  title: string;
  dim?: string;
  right?: ReactNode;
  pages: readonly PageSpec[];
  page: string;
  onPage: (key: string) => void;
  /** At the end of the tab row, for the page being shown. */
  tabsRight?: ReactNode;
  testID?: string;
}) {
  const { width } = useWindowDimensions();
  const index = Math.max(0, pages.findIndex((p) => p.key === page));
  const scroller = useAnimatedRef<Animated.ScrollView>();
  const x = useSharedValue(index);
  // The page shown is drawn at once; the others a moment later, one by one from the nearest, ready to be swiped to.
  const [drawn, setDrawn] = useState<ReadonlySet<string>>(() => new Set([page]));
  if (!drawn.has(page)) setDrawn(new Set(drawn).add(page));
  const far = (key: string) => Math.abs(pages.findIndex((p) => p.key === key) - index);
  const next = pages
    .map((p) => p.key)
    .filter((k) => !drawn.has(k))
    .sort((a, b) => far(a) - far(b))[0];
  useEffect(() => {
    if (next === undefined) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const task = InteractionManager.runAfterInteractions(() => {
      timer = setTimeout(() => startTransition(() => setDrawn((d) => new Set(d).add(next))), NEXT_PAGE_MS);
    });
    return () => {
      task.cancel();
      clearTimeout(timer);
    };
  }, [next]);

  const shown = useRef(index);
  useEffect(() => {
    if (shown.current === index) return;
    shown.current = index;
    scroller.current?.scrollTo({ x: index * width, animated: true });
  }, [index, width, scroller]);
  // a turned phone or a resized window: stay on the same page
  useEffect(() => {
    scroller.current?.scrollTo({ x: shown.current * width, animated: false });
  }, [width, scroller]);

  const settle = useCallback(
    (i: number) => {
      const next = pages[Math.min(pages.length - 1, Math.max(0, i))];
      if (!next || shown.current === i) return;
      shown.current = i;
      onPage(next.key);
    },
    [pages, onPage],
  );
  const onScroll = useAnimatedScrollHandler(
    {
      onScroll: (e) => {
        x.value = e.contentOffset.x / width;
      },
      onMomentumEnd: (e) => {
        runOnJS(settle)(Math.round(e.contentOffset.x / width));
      },
      // let go exactly on a page, there is no momentum and iOS says nothing more
      onEndDrag: (e) => {
        const at = e.contentOffset.x / width;
        if (Math.abs(at - Math.round(at)) < 0.002) runOnJS(settle)(Math.round(at));
      },
    },
    [width, settle],
  );

  return (
    <View style={s.screen} testID={testID}>
      <ScreenTitle title={title} dim={dim} right={right} />
      {pages.length > 1 && (
        <TextTabs
          labels={pages.map((p) => p.label)}
          index={index}
          x={x}
          onIndex={(i) => {
            haptic.tick();
            onPage(pages[i]!.key);
          }}
          right={tabsRight}
        />
      )}
      <View style={s.grow}>
        <Animated.ScrollView
          ref={scroller}
          horizontal
          pagingEnabled
          bounces={false}
          scrollEnabled={pages.length > 1}
          showsHorizontalScrollIndicator={false}
          overScrollMode="never"
          keyboardShouldPersistTaps="handled"
          contentOffset={{ x: index * width, y: 0 }}
          onScroll={onScroll}
          scrollEventThrottle={16}
        >
          {pages.map((p) => (
            <View key={p.key} style={{ width }}>
              {drawn.has(p.key) && <Page shown={p.key === page}>{p.render()}</Page>}
            </View>
          ))}
        </Animated.ScrollView>
        <FadeEdge at="top" height={14} />
      </View>
    </View>
  );
}

/** A page's scrolling body, ending above the dock. */
export function PageScroll({ children, style, testID, refreshControl }: { children: ReactNode; style?: StyleProp<ViewStyle>; testID?: string; refreshControl?: ReactElement<RefreshControlProps> }) {
  const dock = useDockSpace();
  return (
    <ScrollView
      {...WRITABLE}
      testID={testID}
      style={s.grow}
      contentContainerStyle={[s.body, { paddingBottom: dock + 20 }, style]}
      showsVerticalScrollIndicator={false}
      overScrollMode="never"
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled
      refreshControl={refreshControl}
    >
      {children}
    </ScrollView>
  );
}

/** Built once for every row there is, instead of once per row. */
const CLOSE_UP = LinearTransition.duration(190).build();

/** The place of a row in a list. When a row above it goes, it moves up instead of jumping. */
const Place = ({ children, style, onLayout }: { children?: ReactNode; style?: StyleProp<ViewStyle>; onLayout?: (e: LayoutChangeEvent) => void }) => (
  <Animated.View layout={CLOSE_UP} style={style} onLayout={onLayout}>
    {children}
  </Animated.View>
);

const keyOf = (row: ReactElement): string => String(row.key);
const drawRow = ({ item }: { item: ReactElement }): ReactElement => item;

/** The children as rows, where one that did not change stays the very same one: only the others are drawn again. */
function useRows(children: ReactNode): ReactElement[] {
  const last = useRef(new Map<string, ReactElement>());
  const rows = useMemo(
    () =>
      (Children.toArray(children) as ReactElement[]).map((row) => {
        const before = last.current.get(keyOf(row));
        return before !== undefined && same(before, row) ? before : row;
      }),
    [children],
  );
  useEffect(() => {
    last.current = new Map(rows.map((r) => [keyOf(r), r]));
  }, [rows]);
  return rows;
}

/**
 * The same for a list that can be long: each child is a row (give it a key), and
 * only the ones near the screen are drawn. Rows close up when one of them goes.
 */
export function PageList({ children, testID }: { children: ReactNode; testID?: string }) {
  const dock = useDockSpace();
  const shown = useContext(PageShown);
  const rows = useRows(children);
  return (
    <FlatList
      testID={testID}
      data={rows}
      keyExtractor={keyOf}
      renderItem={drawRow}
      CellRendererComponent={Place}
      contentContainerStyle={[s.list, { paddingBottom: dock + 20 }]}
      showsVerticalScrollIndicator={false}
      overScrollMode="never"
      keyboardShouldPersistTaps="handled"
      nestedScrollEnabled
      // few rows at a time, often: a frame has room for them. A page beside the one shown keeps to one screenful
      initialNumToRender={12}
      maxToRenderPerBatch={shown ? 5 : 2}
      updateCellsBatchingPeriod={24}
      windowSize={shown ? 7 : 1}
    />
  );
}

/** A page pushed over the dock: back, its name, its own actions. */
export function PushedPage({ title, dim, lead, right, onBack, children, scroll = true, testID }: { title?: string; dim?: string; lead?: ReactNode; right?: ReactNode; onBack: () => void; children: ReactNode; scroll?: boolean; testID?: string }) {
  const insets = useSafeAreaInsets();
  const foot = useContext(PushedFoot);
  const body = (
    <>
      {title !== undefined && (
        <View style={s.pushedTitle}>
          {lead}
          <Txt v="title" style={s.grow} accessibilityRole="header" testID="page-title">
            {title}
            {dim !== undefined && <Txt v="title" color={C.faint}>{` ${dim}`}</Txt>}
          </Txt>
        </View>
      )}
      {children}
    </>
  );
  return (
    <View style={s.screen} testID={testID}>
      <View style={[s.bar, { paddingTop: insets.top + 4 }]}>
        <IconBtn name="chevl" label="Back" onPress={onBack} color={C.ink} testID="back" />
        <View style={s.grow} />
        {right}
      </View>
      <View style={s.grow}>
        {scroll ? (
          <ScrollView
            {...WRITABLE}
            style={s.grow}
            contentContainerStyle={[s.body, { paddingBottom: insets.bottom + 40 + foot.height }]}
            showsVerticalScrollIndicator={false}
            overScrollMode="never"
            keyboardShouldPersistTaps="handled"
          >
            {body}
          </ScrollView>
        ) : (
          body
        )}
        <FadeEdge at="top" height={12} />
        {foot.height === 0 && <FadeEdge at="bottom" height={insets.bottom + 16} solid={behindButtons(insets.bottom)} />}
      </View>
      {foot.node}
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.bg },
  grow: { flex: 1 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: GUTTER, paddingRight: 14, minHeight: 56 },
  tabs: { flexDirection: 'row', alignItems: 'center', paddingLeft: GUTTER, paddingRight: 14, minHeight: 44 },
  tabWords: { flex: 1, flexDirection: 'row', gap: 22 },
  tab: { height: 44, justifyContent: 'center' },
  tabText: { fontFamily: F.display },
  body: { paddingHorizontal: GUTTER, paddingTop: 8, gap: 16 },
  list: { paddingHorizontal: GUTTER, paddingTop: 8 },
  bar: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, minHeight: 48 },
  pushedTitle: { flexDirection: 'row', alignItems: 'center', gap: 12 },
});
