/**
 * Ways into the app from outside it: the shortcuts of its icon, a tapped
 * notification, "Share → Prisms", and `prisms://` links (`link-target.ts` lists them).
 */
import { useCallback, useEffect, useRef } from 'react';
import { Linking } from 'react-native';
import * as Notifications from 'expo-notifications';

import { useFactContext, useIsHydrated } from '@prisms/ui';
import { tr } from '@prisms/ui/model/terms';

import { onShare, onShortcut, setShortcuts, takeSharedText, takeShortcut } from '../../modules/prisms-native';
import { goTab } from '../nav';
import { displayAddress } from '../session/address';
import { confirmComputer } from '../session/confirm';
import { checkServer, getServer, pairWith } from '../session/server';
import { openCapture } from '../tasks/capture';
import { openTask } from '../tasks/sheet';
import { useTimers } from '../timers/timers';
import { anySheetOpen, closeSheets, showToast } from '../ui/overlay';
import { askFirst } from '../ui/pickers';
import { readLink, type LinkTarget } from './link-target';

/** A cold start hands the same first link over again after every sign-in: it is followed once. */
let followedFirst = false;

export function Links() {
  const { timers, clockOut, activeBreak, resumeFromBreak } = useTimers();
  const { tree } = useFactContext();
  const hydrated = useIsHydrated();
  const latest = useRef({ timers, clockOut, activeBreak, resumeFromBreak, tree });
  latest.current = { timers, clockOut, activeBreak, resumeFromBreak, tree };
  /** Links that need this phone's data wait until it has been read. */
  const waiting = useRef<LinkTarget[]>([]);
  const ready = useRef(hydrated);
  ready.current = hydrated;

  const follow = useCallback((target: LinkTarget) => {
    if (!ready.current) {
      waiting.current.push(target);
      return;
    }
    const now = latest.current;
    switch (target.kind) {
      case 'today':
        goTab('Today', 'myday');
        return;
      case 'agenda':
        goTab('Today', 'agenda');
        return;
      case 'habits':
        goTab('Habits');
        return;
      case 'note':
        goTab('Journal', 'write');
        return;
      case 'add':
        closeSheets();
        openCapture({ text: target.text });
        return;
      case 'task':
        closeSheets();
        if (now.tree.byId.has(target.id)) openTask(target.id);
        else showToast({ text: tr('That task is not here any more.'), icon: 'info' });
        return;
      case 'clock-out':
        closeSheets();
        if (now.timers.length > 0) now.clockOut(now.timers);
        else goTab('Today', 'myday');
        return;
      case 'resume':
        // V-27: any app or web page can open a link, and this one starts clocks
        if (now.activeBreak) {
          askFirst({
            title: 'End your break?',
            text: 'Your clock starts again on what you were doing.',
            yes: 'Back to work',
            no: 'Not yet',
            onYes: () => void latest.current.resumeFromBreak(),
          });
        } else goTab('Today', 'myday');
        return;
      case 'connect':
        if (target.origin === getServer()) return;
        void checkServer(target.origin).then((r) => {
          if (r.kind === 'ok') void confirmComputer(r.computer, { onYes: () => pairWith(r.computer) });
          else showToast({ text: `Prisms did not answer at ${displayAddress(target.origin)}.`, icon: 'alert', tone: 'bad' });
        });
    }
  }, []);

  useEffect(() => {
    if (!hydrated) return;
    const list = waiting.current;
    waiting.current = [];
    for (const target of list) follow(target);
  }, [hydrated, follow]);

  useEffect(() => {
    const open = (url: string | null | undefined) => {
      const target = url ? readLink(url) : null;
      if (target) follow(target);
    };
    const tapped = (r: Notifications.NotificationResponse | null) => {
      const url: unknown = r?.notification.request.content.data?.['url'];
      if (typeof url === 'string') open(url);
    };
    if (!followedFirst) {
      followedFirst = true;
      void Linking.getInitialURL().then(open, () => undefined);
      tapped(Notifications.getLastNotificationResponse());
      open(takeShortcut());
      const shared = takeSharedText();
      if (shared) follow({ kind: 'add', text: shared });
    }
    const link = Linking.addEventListener('url', (e) => open(e.url));
    const tap = Notifications.addNotificationResponseReceivedListener(tapped);
    // one that is still being written down is not pushed aside by the next
    const share = onShare((text) => follow({ kind: 'add', text }), () => !anySheetOpen());
    const shortcut = onShortcut(open);
    setShortcuts([
      { id: 'add', label: tr('Add a task'), url: 'prisms://add', icon: 'add' },
      { id: 'note', label: "Today's note", url: 'prisms://note', icon: 'note' },
      { id: 'agenda', label: tr('Agenda'), url: 'prisms://agenda', icon: 'door' },
    ]);
    return () => {
      link.remove();
      tap.remove();
      share();
      shortcut();
    };
  }, [follow]);
  return null;
}
