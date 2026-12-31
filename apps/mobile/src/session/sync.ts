/**
 * Keeping one account in sync with its server.
 *
 * The screens never wait for this: they read the phone's own database. Nothing
 * is sent before the server has said that this account is the one signed in,
 * because the queue of changes on this phone belongs to it (session-boot.ts).
 *
 * When the computer goes quiet, its connection is given a moment to repair
 * itself; then the server is asked what is wrong (the sign-in may have ended),
 * and if nobody answers, the computer is looked for at another address. It is let
 * in there without asking: the connection itself shows that it is the one this phone
 * was paired with (server.ts), and nobody in between can read it.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';

import type { CommandRejection } from '@prisms/ui';
import { clearAccountClientState } from '@prisms/ui/model/account-state';
import { rememberUser, settleBootSession, type SessionUser } from '@prisms/ui/model/session-boot';

import { lanAddresses } from '../../modules/prisms-native';
import type { SyncPhase } from '../lib/app';
import { checkSession } from './auth';
import { connectDb, dbFor, wipeAccount } from './db';
import { findServer, getServer, pairedId, pairWith } from './server';

const RETRY_MS = 15_000;
/** How long the connection may be gone before asking: a blip repairs itself. */
const GONE_MS = 8_000;
/** The right address answers at once. After this long, start looking around as well. */
const SLOW_MS = 2_500;
/** PowerSync dates a finished sync in whole seconds. */
const SECOND_MS = 1_500;
/** On a network where the computer was not found, how long until the next look. */
const LOOK_AGAIN_MS = 5 * 60_000;

/** Where and when this phone last looked, so that it doesn't keep calling on a network its computer isn't on. */
const looked = { nets: '', at: 0 };

/** The computer may be at another address by now. When it is, the app moves over (which starts the syncing anew). */
async function lookElsewhere(signal: AbortSignal, everywhere: boolean): Promise<void> {
  const id = pairedId();
  const nets = lanAddresses().join();
  if (id === null || nets === '' || AppState.currentState !== 'active') return;
  if (nets === looked.nets && Date.now() - looked.at < LOOK_AGAIN_MS) return;
  Object.assign(looked, { nets, at: Date.now() });
  const found = await findServer(signal, { id, everywhere });
  if (found !== null && !signal.aborted && found.origin !== getServer()) pairWith(found);
}

export function useSync({
  user,
  origin,
  onSwitch,
  onReject,
}: {
  user: SessionUser;
  origin: string;
  /** Another account is the one signed in on this phone. */
  onSwitch: (user: SessionUser) => void;
  onReject: (r: CommandRejection[]) => void;
}): { phase: SyncPhase; caughtUp: boolean; retry: () => void; stop: () => void } {
  const [phase, setPhase] = useState<SyncPhase>('checking');
  const [caughtUp, setCaughtUp] = useState(false);
  const [round, setRound] = useState(0);
  /** "Try again" was pressed: then the whole network may be searched, once. */
  const pressed = useRef(false);
  const latest = useRef({ user, onSwitch, onReject });
  latest.current = { user, onSwitch, onReject };
  /** Set at sign-out: the database is being wiped, so the clean-up below must not touch it. */
  const stopped = useRef(false);

  useEffect(() => {
    const db = dbFor(user.id);
    const over = new AbortController();
    const everywhere = pressed.current;
    pressed.current = false;
    let connected = false;
    let stopUpload: (() => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gone: ReturnType<typeof setTimeout> | undefined;
    let asking = false;
    /** When this connection opened: what the computer had by then is here once a sync has finished after it. */
    let openedAt = 0;

    const disconnect = () => {
      stopUpload?.();
      stopUpload = undefined;
      if (connected && !stopped.current) void db.disconnect().catch(() => undefined);
      connected = false;
    };

    const ask = async () => {
      if (asking || over.signal.aborted || stopped.current) return;
      asking = true;
      clearTimeout(timer);
      const slow = setTimeout(() => void lookElsewhere(over.signal, everywhere), SLOW_MS);
      const outcome = settleBootSession(latest.current.user, await checkSession(origin));
      clearTimeout(slow);
      asking = false;
      if (over.signal.aborted || stopped.current) return;
      switch (outcome.action) {
        case 'keep': {
          rememberUser(outcome.user);
          setPhase('on');
          if (connected) return;
          connected = true;
          try {
            const stop = await connectDb(db, origin, { onReject: (r) => latest.current.onReject(r), onSignedOut: () => void ask() });
            if (over.signal.aborted || stopped.current || !connected) stop();
            else stopUpload = stop;
          } catch {
            connected = false;
            setPhase('offline');
            timer = setTimeout(() => void ask(), RETRY_MS);
          }
          return;
        }
        case 'switch':
          // V-17: this phone is someone else's now, and what it holds is not theirs
          stopped.current = true;
          stopUpload?.();
          await wipeAccount(user.id).catch(() => undefined);
          clearAccountClientState(user.id);
          latest.current.onSwitch(outcome.user);
          return;
        case 'sign-in':
          disconnect();
          setPhase('expired');
          return;
        case 'offline':
          // once connected, PowerSync and the upload loop keep trying by themselves
          if (!db.currentStatus.connected) setPhase('offline');
          timer = setTimeout(() => void ask(), RETRY_MS);
          void lookElsewhere(over.signal, everywhere);
      }
    };

    const unwatch = db.registerListener({
      statusChanged: (status) => {
        if (!connected || over.signal.aborted || stopped.current) return;
        if (status.connected) {
          clearTimeout(gone);
          gone = undefined;
          openedAt ||= Date.now();
          setCaughtUp((status.lastSyncedAt?.getTime() ?? 0) >= openedAt - SECOND_MS);
          setPhase('on');
        } else {
          openedAt = 0;
          setCaughtUp(false);
          gone ??= setTimeout(() => {
            gone = undefined;
            void ask();
          }, GONE_MS);
        }
      },
    });

    setPhase((p) => (p === 'expired' ? 'checking' : p));
    void ask();
    // back on screen after a while: the sign-in may have ended meanwhile, or the network come back
    let leftAt = 0;
    const sub = AppState.addEventListener('change', (state) => {
      if (state !== 'active') leftAt = Date.now();
      else if (Date.now() - leftAt > 5_000) void ask();
    });
    return () => {
      over.abort();
      setCaughtUp(false);
      clearTimeout(timer);
      clearTimeout(gone);
      unwatch();
      sub.remove();
      disconnect();
    };
  }, [user.id, origin, round]);

  const retry = useCallback(() => {
    // asked for: look around again even where that was just done
    looked.at = 0;
    pressed.current = true;
    setRound((r) => r + 1);
  }, []);
  const stop = useCallback(() => {
    stopped.current = true;
  }, []);
  return { phase, caughtUp, retry, stop };
}
