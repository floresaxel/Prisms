/**
 * Where you can go. Five places live in the dock; everything else is a page
 * pushed over them. Sheets sit above the navigator, so they navigate through
 * `go` rather than a hook.
 */
import type { BottomTabScreenProps } from '@react-navigation/bottom-tabs';
import { createNavigationContainerRef, StackActions, type NavigatorScreenParams } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';

import { screenMoves } from './ui/moving';
import { closeSheets } from './ui/overlay';
import type { NoteScale } from './journal/scale';

export type TabName = 'Plan' | 'Tasks' | 'Today' | 'Habits' | 'Journal';

/** `page` opens one of the tab's swipeable pages; `at` makes asking for the same page twice count. */
export interface TabParams {
  page?: string;
  at?: number;
}
export type Tabs = Record<TabName, TabParams | undefined>;

export type Routes = {
  tabs: NavigatorScreenParams<Tabs> | undefined;
  vision: { id: string };
  project: { id: string };
  habit: { id: string };
  /** The note of a day, or with `scale` of the week, month or quarter it is in. */
  day: { date: string; scale?: NoteScale };
  review: undefined;
  analytics: undefined;
  automations: undefined;
  settings: undefined;
};

export const nav = createNavigationContainerRef<Routes>();

type Pushed = Exclude<keyof Routes, 'tabs'>;

export type TabProps<K extends TabName> = BottomTabScreenProps<Tabs, K>;
export type PageProps<K extends Pushed> = NativeStackScreenProps<Routes, K>;

/** Open a page over the current one (closing any sheet that is up). */
export function go<K extends Pushed>(name: K, ...params: Routes[K] extends undefined ? [] : [Routes[K]]): void {
  closeSheets();
  if (!nav.isReady()) return;
  screenMoves();
  // the types of `navigate` can't follow a generic key
  (nav.navigate as (n: string, p?: unknown) => void)(name, params[0]);
}

/** The same, also over a page of its own kind: Back then leads to the one it was opened from. */
export function push<K extends Pushed>(name: K, params: Routes[K]): void {
  closeSheets();
  if (!nav.isReady()) return;
  screenMoves();
  nav.dispatch(StackActions.push(name, params));
}

export function goTab(tab: TabName, page?: string): void {
  closeSheets();
  if (!nav.isReady()) return;
  nav.navigate('tabs', { screen: tab, params: page === undefined ? undefined : { page, at: Date.now() } });
}

export const goBack = (): void => {
  if (!nav.isReady() || !nav.canGoBack()) return;
  screenMoves();
  nav.goBack();
};
