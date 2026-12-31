/**
 * The app's own native bits: Kotlin in `android`, Swift in `ios`, the same
 * functions in both. Every call is safe where the module is missing (tests): it
 * does nothing and answers "no".
 */
import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';

export interface LiveOptions {
  title: string;
  text: string;
  /** Epoch ms the clock counts up from, or down to with `countdown`. */
  at: number;
  countdown?: boolean;
  /** Opened by tapping it. */
  url: string;
  actionLabel?: string;
  actionUrl?: string;
}

export interface ShortcutSpec {
  id: string;
  label: string;
  url: string;
  icon: 'add' | 'note' | 'door';
}

interface NativeBits {
  showLive(options: LiveOptions): boolean;
  hideLive(): void;
  takeSharedText(): string | null;
  setShortcuts(items: ShortcutSpec[]): boolean;
  lanAddresses(): string[];
  discover(port: number, call: string, ms: number): Promise<string[]>;
  knock(hosts: string[], port: number, ms: number): Promise<string[]>;
  trustComputer(keys: string[]): void;
  identify(host: string, port: number, ms: number): Promise<{ key: string; body: string } | null>;
  copyCookies(from: string, to: string): boolean;
  forgetShared(): void;
  /** iPhone only. */
  takeShortcut?(): string | null;
  zoneOffset?(zone: string, at: number): number | null;
  /** Android: what was shared. */
  addListener(event: 'onShare', listener: (e: { text: string }) => void): { remove(): void };
  /** iPhone: something may be waiting to be taken. */
  addListener(event: 'onArrived', listener: () => void): { remove(): void };
}

const native = requireOptionalNativeModule<NativeBits>('PrismsNative');

/**
 * The running timer outside the app, with a clock the phone ticks by itself: a
 * notification on Android, a Live Activity on an iPhone (iOS 16.2 and later).
 */
export const showLive = (options: LiveOptions): boolean => native?.showLive(options) ?? false;
export const hideLive = (): void => native?.hideLive();

/** Text shared into the app before it was running (read once). */
export const takeSharedText = (): string | null => native?.takeSharedText() ?? null;
/** Drop what was shared and not taken yet: it belongs to whoever just signed out. */
export const forgetShared = (): void => native?.forgetShared();
/** …and while it was already open. On an iPhone it waits for as long as `ready` says no. Returns the unsubscribe. */
export function onShare(listener: (text: string) => void, ready: () => boolean): () => void {
  if (Platform.OS === 'ios') return onArrived(() => (ready() ? takeSharedText() : null), listener);
  const sub = native?.addListener('onShare', (e) => listener(e.text));
  return () => sub?.remove();
}

/** The app icon's long-press menu. */
export const setShortcuts = (items: ShortcutSpec[]): boolean => native?.setShortcuts(items) ?? false;
/** iPhone: the link of the entry the app was started with (read once). Android opens the link itself. */
export const takeShortcut = (): string | null => native?.takeShortcut?.() ?? null;
/** …and while it was already running. Returns the unsubscribe. */
export const onShortcut = (listener: (url: string) => void): (() => void) => (Platform.OS === 'ios' ? onArrived(takeShortcut, listener) : () => undefined);

/** What comes in on an iPhone waits on the native side until it is taken, so nothing is lost before there is anyone to listen. */
function onArrived(take: () => string | null, listener: (what: string) => void): () => void {
  const sub = native?.addListener('onArrived', () => {
    const what = take();
    if (what !== null) listener(what);
  });
  return () => sub?.remove();
}

/**
 * iPhone: how many seconds the clocks of a time zone are ahead of UTC at a moment
 * (epoch ms). Null for a zone that doesn't exist, and where nobody can say.
 */
export const zoneOffset = (zone: string, at: number): number | null => native?.zoneOffset?.(zone, at) ?? null;

/** The local networks this phone is on: its address there and the network's size, `192.168.1.24/24`. */
export const lanAddresses = (): string[] => native?.lanAddresses() ?? [];
/** Ask there who has Prisms: `192.168.1.20:8787`. Android shouts `call` at `port`; an iPhone, which may not, looks for the service by its name (Bonjour). */
export const discover = async (port: number, call: string, ms: number): Promise<string[]> => (await native?.discover(port, call, ms)) ?? [];
/** Which of these addresses take a connection. Ends soon after the first does, so ask again about the others when that is not the one. */
export const knock = async (hosts: string[], port: number, ms: number): Promise<string[]> => (await native?.knock(hosts, port, ms)) ?? [];
/**
 * From now on a server whose certificate carries this key is trusted, along with those
 * the phone trusts anyway. It is the key of the user's own computer, base64 of DER; null
 * when there is none.
 */
export const trustComputer = (key: string | null): void => native?.trustComputer(key === null ? [] : [key]);
/** Which key the server there has, and what it says at `/phone/hello`. Whoever answers is listened to, so nothing goes along but the question. */
export const identify = async (host: string, port: number, ms: number): Promise<{ key: string; body: string } | null> => (await native?.identify(host, port, ms)) ?? null;
/** Take the sign-in along to the same server's new address, and leave none at the old one. */
export const copyCookies = (from: string, to: string): boolean => native?.copyCookies(from, to) ?? false;
