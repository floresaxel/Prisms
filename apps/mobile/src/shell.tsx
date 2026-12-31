/**
 * The signed-in app: this account's database, the shared read layer over it,
 * the timers, the pages, and what floats above them.
 */
import { useCallback, useEffect, useMemo, useRef, type ReactElement, type ReactNode } from 'react';
import { PowerSyncContext } from '@powersync/react';
import { createBottomTabNavigator, type BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { DefaultTheme, NavigationContainer, useIsFocused } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';

import { loadImportedHlcFloor, PrismsDataLater, PrismsDataProvider, useCommands, useHabitAutoComplete, useRoadmapExpiry, type CommandContext, type CommandRejection } from '@prisms/ui';
import { clearAccountClientState } from '@prisms/ui/model/account-state';
import { forgetCachedUser, type SessionUser } from '@prisms/ui/model/session-boot';
import { TaskStepsProvider } from '@prisms/ui/model/task-steps';
import { useLanguageProfile } from '@prisms/ui/model/terms';

import { forgetShared, hideLive } from '../modules/prisms-native';
import { AccountBubble } from './account/bubble';
import { getDeviceId } from './device';
import { Dock, PagePill, useDockHeight, usePillHeight } from './dock';
import { AppContext, CommandsContext, type AppApi } from './lib/app';
import { MinuteProvider } from './lib/clock';
import { DeviceClock } from './lib/device-clock';
import { Links } from './lib/links';
import { stayUp } from './lib/problems';
import { refusedWhy } from './lib/refused';
import { LiveTimer } from './lib/live-timer';
import { Reminders, stopReminders } from './lib/reminders';
import { tidySoon, tidyWhenAway } from './lib/tidy';
import { goBack, nav, type Routes, type Tabs } from './nav';
import { signOut } from './session/auth';
import { dbFor, pendingCount, wipeAccount } from './session/db';
import { clearShared } from './session/shared-files';
import { useSync } from './session/sync';
import { SignInAgainSheet } from './session/welcome';
import { AnalyticsScreen } from './account/analytics';
import { AutomationsScreen } from './account/automations';
import { ReviewScreen } from './account/review';
import { SettingsScreen } from './account/settings';
import { HabitScreen } from './habits/habit';
import { HabitsTab } from './habits/tab';
import { DayScreen } from './journal/day';
import { JournalTab } from './journal/tab';
import { PlanTab } from './plan/tab';
import { ProjectScreen } from './plan/project';
import { VisionScreen } from './plan/vision';
import { openCapture } from './tasks/capture';
import { openRunning } from './tasks/running';
import { TasksTab } from './tasks/tab';
import { C } from './theme';
import { TimersProvider } from './timers/timers';
import { TodayTab } from './today/tab';
import { Boundary } from './ui/boundary';
import { haptic } from './ui/haptics';
import { Behind, openSheet, OverlayHost, showToast } from './ui/overlay';
import { DockSpace, HeadRight, PushedFoot } from './ui/page';
import { askFirst } from './ui/pickers';

const Stack = createNativeStackNavigator<Routes>();
const Tab = createBottomTabNavigator<Tabs>();

const NAV_THEME = {
  ...DefaultTheme,
  colors: { ...DefaultTheme.colors, background: C.bg, card: C.bg, border: C.border, primary: C.accent, text: C.ink },
};

/** §13.1/R20: seen once per launch, before any command is made, so new edits still sort after imported ones. */
let floored = false;

export function SignedIn({ user, origin, onSwitch, onSignedOut }: { user: SessionUser; origin: string; onSwitch: (user: SessionUser) => void; onSignedOut: () => void }) {
  if (!floored) {
    floored = true;
    loadImportedHlcFloor();
  }
  const db = dbFor(user.id);
  const onReject = useCallback((rejections: CommandRejection[]) => {
    if (rejections.length === 0) return;
    haptic.no();
    showToast({ text: refusedWhy(rejections[0]!.reject_code), icon: 'alert', tone: 'bad', ms: 7000 });
  }, []);
  const { phase, caughtUp, retry, stop } = useSync({ user, origin, onSwitch, onReject });
  const signInAgain = useCallback(() => {
    openSheet((p) => <SignInAgainSheet {...p} origin={origin} user={user} onSignedIn={(next) => (next.id === user.id ? retry() : onSwitch(next))} />);
  }, [origin, user, retry, onSwitch]);
  const sync = useMemo(() => ({ phase, caughtUp, retry, signInAgain }), [phase, caughtUp, retry, signInAgain]);
  // said once; after that the red dot on the avatar keeps saying it
  useEffect(() => {
    if (phase === 'expired') showToast({ text: 'Sign in again to keep syncing. What you do here is kept.', icon: 'lock', action: { label: 'Sign in', onPress: signInAgain }, ms: 9000 });
    // only when it happens, not whenever the callback is made anew
  }, [phase]);

  // the app may have been closed right after a backup was handed over
  useEffect(clearShared, []);

  const leaving = useRef(false);
  const leave = useCallback(async () => {
    if (leaving.current) return;
    leaving.current = true;
    stop();
    await stopReminders();
    await wipeAccount(user.id).catch(() => undefined);
    clearAccountClientState(user.id);
    forgetShared();
    forgetCachedUser();
    await signOut(origin);
    // the clock outside the app too: a break is this phone's own, and outlives the data
    hideLive();
    onSignedOut();
  }, [stop, user.id, origin, onSignedOut]);
  const askToLeave = useCallback(async () => {
    const pending = await pendingCount(db).catch(() => 0);
    askFirst({
      title: 'Sign out?',
      text:
        pending > 0
          ? `${pending} ${pending === 1 ? 'change' : 'changes'} made on this phone ${pending === 1 ? "hasn't" : "haven't"} reached your computer yet and will be lost. Connect to your computer first to keep ${pending === 1 ? 'it' : 'them'}.`
          : 'Your data is removed from this phone. It stays on your computer.',
      yes: pending > 0 ? 'Lose them and sign out' : 'Sign out',
      danger: true,
      onYes: () => void leave(),
    });
  }, [db, leave]);

  const ctx = useMemo<CommandContext>(() => ({ userId: user.id, deviceId: getDeviceId() }), [user.id]);
  return (
    <PowerSyncContext.Provider value={db}>
      <PrismsDataProvider db={db}>
        <AppFrame user={user} ctx={ctx} sync={sync} signOut={() => void askToLeave()} />
      </PrismsDataProvider>
    </PowerSyncContext.Provider>
  );
}

function AppFrame({ user, ctx, sync, signOut: leave }: { user: SessionUser; ctx: CommandContext; sync: AppApi['sync']; signOut: () => void }) {
  const commands = useCommands(ctx);
  const api = useMemo<AppApi>(() => ({ user, ctx, commands, sync, signOut: leave }), [user, ctx, commands, sync, leave]);
  return (
    <AppContext.Provider value={api}>
      <CommandsContext.Provider value={commands}>
        <MinuteProvider>
          <TaskStepsProvider>
            <TimersProvider userId={user.id} commands={commands}>
              <PrismsDataLater on>
                <Upkeep ctx={ctx} />
              </PrismsDataLater>
              <Pages />
            </TimersProvider>
          </TaskStepsProvider>
        </MinuteProvider>
      </CommandsContext.Provider>
    </AppContext.Provider>
  );
}

/** What runs by itself while the app is open, none of it drawn. */
function Upkeep({ ctx }: { ctx: CommandContext }) {
  return (
    <>
      <AutoComplete ctx={ctx} />
      <Expiry ctx={ctx} />
      <DeviceClock />
      <LiveTimer />
      <Reminders />
    </>
  );
}
function AutoComplete({ ctx }: { ctx: CommandContext }) {
  useHabitAutoComplete(ctx);
  return null;
}
function Expiry({ ctx }: { ctx: CommandContext }) {
  useRoadmapExpiry(ctx);
  return null;
}

const ACCOUNT = <AccountBubble />;
const PILL = <PagePill onOpen={openRunning} />;

const guarded = ({ children, route }: { children: ReactElement; route: { name: string } }): ReactElement =>
  route.name === 'tabs' ? children : (
    <Boundary where={route.name} leave={{ label: 'Back', onPress: goBack }}>
      {children}
    </Boundary>
  );
/** A tab that is covered follows what changes a moment later than the page on screen. */
const Covered = ({ children }: { children: ReactNode }) => <PrismsDataLater on={!useIsFocused()}>{children}</PrismsDataLater>;
const guardedTab = ({ children, route }: { children: ReactElement; route: { name: string } }): ReactElement => (
  <Boundary where={route.name}>
    <Covered>{children}</Covered>
  </Boundary>
);

function Pages() {
  const dock = useDockHeight();
  const pill = usePillHeight();
  const foot = useMemo(() => ({ node: PILL, height: pill }), [pill]);
  useEffect(tidyWhenAway, []);
  useEffect(() => stayUp(() => showToast({ text: 'Something went wrong there. Nothing you saved is lost.', icon: 'alert', tone: 'bad' })), []);
  return (
    <DockSpace.Provider value={dock}>
      <HeadRight.Provider value={ACCOUNT}>
        <PushedFoot.Provider value={foot}>
          <Behind>
            <NavigationContainer ref={nav} theme={NAV_THEME} onStateChange={tidySoon}>
              <Stack.Navigator screenLayout={guarded} screenOptions={{ headerShown: false, animation: 'ios_from_right', contentStyle: { backgroundColor: C.bg } }}>
                <Stack.Screen name="tabs" component={TabPages} />
                <Stack.Screen name="vision" component={VisionScreen} />
                <Stack.Screen name="project" component={ProjectScreen} />
                <Stack.Screen name="habit" component={HabitScreen} />
                <Stack.Screen name="day" component={DayScreen} />
                <Stack.Screen name="review" component={ReviewScreen} />
                <Stack.Screen name="analytics" component={AnalyticsScreen} />
                <Stack.Screen name="automations" component={AutomationsScreen} />
                <Stack.Screen name="settings" component={SettingsScreen} />
              </Stack.Navigator>
            </NavigationContainer>
          </Behind>
        </PushedFoot.Provider>
        <Links />
        <OverlayHost toastBottom={dock + 10} />
      </HeadRight.Provider>
    </DockSpace.Provider>
  );
}

const renderDock = (p: BottomTabBarProps): ReactNode => <Dock {...p} onAdd={() => openCapture()} onRunning={openRunning} />;

function TabPages() {
  // words are looked up while drawing: a new language profile (picked on the Settings page above) redraws these
  const profile = useLanguageProfile();
  return (
    <Tab.Navigator key={profile} screenLayout={guardedTab} initialRouteName="Today" backBehavior="initialRoute" tabBar={renderDock} screenOptions={{ headerShown: false, animation: 'fade', sceneStyle: { backgroundColor: C.bg } }}>
      <Tab.Screen name="Plan" component={PlanTab} />
      <Tab.Screen name="Tasks" component={TasksTab} />
      <Tab.Screen name="Today" component={TodayTab} />
      <Tab.Screen name="Habits" component={HabitsTab} />
      <Tab.Screen name="Journal" component={JournalTab} />
    </Tab.Navigator>
  );
}
