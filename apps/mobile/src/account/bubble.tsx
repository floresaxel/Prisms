/** You, at the top right of every tab: how syncing is going, what waits for a look, and the quieter pages. */
import { StyleSheet, View } from 'react-native';

import { useStatus } from '@powersync/react';
import { useReviewInbox, useSyncQueue } from '@prisms/ui';
import { usePendingSessionReviews } from '@prisms/ui/model/session-reviews';
import { plural } from '@prisms/ui/model/terms';

import { useMinute } from '../lib/clock';
import { useApp } from '../lib/app';
import { go, type Routes } from '../nav';
import { C, F, R, SHADOW } from '../theme';
import { Btn, Press } from '../ui/controls';
import { Ic, type IconName } from '../ui/icon';
import { Card } from '../ui/layout';
import { hideToast, openSheet, Sheet, SheetScroll, useSheet } from '../ui/overlay';
import { Txt } from '../ui/text';

/** How many things wait for a look: sessions without a focus, and what the server could not settle. */
export const useReviewCount = (): number => useReviewInbox().length + usePendingSessionReviews().length;

export interface SyncState {
  tone: 'good' | 'busy' | 'away' | 'stopped';
  text: string;
  hint: string | null;
}

const ago = (since: number, now: number): string => {
  const min = Math.max(0, Math.round((now - since) / 60_000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 60 * 24) return `${plural(Math.round(min / 60), 'hour')} ago`;
  return `${plural(Math.round(min / 1440), 'day')} ago`;
};

/** Where this phone stands against the computer, in words. */
export function useSyncState(): SyncState {
  const { sync } = useApp();
  const { pending } = useSyncQueue();
  const { connected, lastSyncedAt } = useStatus();
  const now = useMinute();
  const waiting = pending > 0 ? `${plural(pending, 'change')} ${pending === 1 ? 'waits' : 'wait'} on this phone and ${pending === 1 ? 'is' : 'are'} sent` : null;
  const last = lastSyncedAt ? `Last in sync ${ago(lastSyncedAt.getTime(), now)}.` : null;
  if (sync.phase === 'expired') return { tone: 'stopped', text: 'Sign in again to keep syncing', hint: waiting ? `${waiting} once you have.` : 'Everything you do here is kept until then.' };
  if (sync.phase === 'offline' || (sync.phase === 'on' && !connected && pending > 0)) {
    return { tone: 'away', text: "Your computer can't be reached", hint: [waiting ? `${waiting} as soon as it can be reached.` : 'You can keep working.', last].filter(Boolean).join(' ') };
  }
  if (sync.phase === 'checking' || !connected || !sync.caughtUp) return { tone: 'busy', text: 'Connecting to your computer', hint: last };
  if (pending > 0) return { tone: 'busy', text: `Sending ${plural(pending, 'change')}`, hint: null };
  return { tone: 'good', text: 'In sync with your computer', hint: null };
}

const DOT: Record<SyncState['tone'], string | null> = { good: null, busy: null, away: C.amber, stopped: C.red };

const Avatar = ({ name, size }: { name: string; size: number }) => (
  <View style={[s.avatar, { width: size, height: size, borderRadius: size / 2 }]}>
    <Txt style={[s.initial, { fontSize: size * 0.42, lineHeight: size * 0.56 }]}>{(name.trim()[0] ?? '?').toUpperCase()}</Txt>
  </View>
);

export function AccountBubble() {
  const { user } = useApp();
  const waiting = useReviewCount();
  const { tone, text } = useSyncState();
  const dot = DOT[tone];
  return (
    <Press
      style={s.bubble}
      onPress={() => {
        // the sheet says the same, with the same button
        if (tone === 'stopped') hideToast();
        openAccount();
      }}
      accessibilityLabel={['You', text, waiting > 0 ? `${waiting} to review` : null].filter(Boolean).join(', ')}
      testID="account"
    >
      <Avatar name={user.name || user.email} size={40} />
      {waiting > 0 && (
        <View style={s.badge}>
          <Txt style={s.badgeText}>{waiting > 99 ? '99+' : waiting}</Txt>
        </View>
      )}
      {dot && <View style={[s.dot, { backgroundColor: dot }]} testID={`sync-${tone}`} />}
    </Press>
  );
}

export const openAccount = (): void => {
  openSheet((p) => (
    <Sheet {...p} label="You" testID="account-sheet">
      <Body />
    </Sheet>
  ));
};

const PAGES: readonly { page: 'review' | 'analytics' | 'automations' | 'settings'; label: string; icon: IconName }[] = [
  { page: 'review', label: 'Review', icon: 'inbox' },
  { page: 'analytics', label: 'Analytics', icon: 'chart' },
  { page: 'automations', label: 'Automations', icon: 'zap' },
  { page: 'settings', label: 'Settings', icon: 'sliders' },
];

const SYNC_ICON: Record<SyncState['tone'], { icon: IconName; color: string }> = {
  good: { icon: 'check', color: C.green },
  busy: { icon: 'swap', color: C.accent },
  away: { icon: 'alert', color: C.amber },
  stopped: { icon: 'lock', color: C.red },
};

function Body() {
  const { user, sync, signOut } = useApp();
  const { close } = useSheet();
  const waiting = useReviewCount();
  const state = useSyncState();
  const { icon, color } = SYNC_ICON[state.tone];
  const open = (page: keyof Routes & (typeof PAGES)[number]['page']) => {
    close();
    go(page);
  };
  return (
    <SheetScroll>
      <View style={s.who}>
        <Avatar name={user.name || user.email} size={52} />
        <View style={s.grow}>
          <Txt v="h1" numberOfLines={1}>
            {user.name || user.email}
          </Txt>
          {user.name ? (
            <Txt v="small" numberOfLines={1}>
              {user.email}
            </Txt>
          ) : null}
        </View>
      </View>
      <Card style={s.sync} testID="sync-state">
        <View style={s.syncIcon}>
          <Ic name={icon} size={18} color={color} weight={2.4} />
        </View>
        <View style={s.grow}>
          <Txt v="bodyMedium" testID="sync-text">
            {state.text}
          </Txt>
          {state.hint && <Txt v="small">{state.hint}</Txt>}
          {state.tone === 'stopped' && <Btn title="Sign in" small kind="primary" onPress={() => (close(), sync.signInAgain())} style={s.syncBtn} testID="sync-signin" />}
          {state.tone === 'away' && <Btn title="Try again" small onPress={sync.retry} style={s.syncBtn} testID="sync-retry" />}
        </View>
      </Card>
      <Card style={s.list}>
        {PAGES.map((x, i) => (
          <Press key={x.page} style={[s.row, i < PAGES.length - 1 && s.line]} onPress={() => open(x.page)} testID={`open-${x.page}`} accessibilityLabel={x.label}>
            <Ic name={x.icon} size={20} color={C.dim} weight={2} />
            <Txt v="body" style={s.grow}>
              {x.label}
            </Txt>
            {x.page === 'review' && waiting > 0 && (
              <View style={s.count}>
                <Txt style={s.badgeText}>{waiting}</Txt>
              </View>
            )}
            <Ic name="chevr" size={16} color={C.faint} weight={2.2} />
          </Press>
        ))}
      </Card>
      <Btn title="Sign out" kind="plain" onPress={() => (close(), signOut())} testID="sign-out" />
    </SheetScroll>
  );
}

const BADGE = 19;

const s = StyleSheet.create({
  grow: { flex: 1 },
  bubble: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  avatar: { backgroundColor: C.surface, alignItems: 'center', justifyContent: 'center', ...SHADOW.card },
  initial: { fontFamily: F.displaySemi, color: C.ink },
  badge: { position: 'absolute', top: -1, right: -2, minWidth: BADGE, height: BADGE, borderRadius: BADGE / 2, paddingHorizontal: 5, backgroundColor: C.accent, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: C.bg },
  badgeText: { fontFamily: F.semi, fontSize: 11.5, lineHeight: 15, color: '#fff' },
  dot: { position: 'absolute', bottom: 1, right: 2, width: 12, height: 12, borderRadius: 6, borderWidth: 2, borderColor: C.bg },
  who: { flexDirection: 'row', alignItems: 'center', gap: 14, paddingTop: 6 },
  sync: { flexDirection: 'row', gap: 12, paddingVertical: 13 },
  syncIcon: { width: 22, height: 23, alignItems: 'center', justifyContent: 'center' },
  syncBtn: { alignSelf: 'flex-start', marginTop: 10 },
  list: { paddingVertical: 2 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 54 },
  line: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.border2 },
  count: { minWidth: 22, height: 22, borderRadius: R.pill, paddingHorizontal: 6, backgroundColor: C.accent, alignItems: 'center', justifyContent: 'center' },
});
