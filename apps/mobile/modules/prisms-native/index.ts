/**
 * The app's own native bits (Android). Every call is safe where the module is
 * missing (iOS, tests): it does nothing and answers "no".
 */
import { requireOptionalNativeModule } from 'expo';

export interface LiveOptions {
  title: string;
  text: string;
  /** Epoch ms the clock counts up from, or down to with `countdown`. */
  at: number;
  countdown?: boolean;
  /** Opened by tapping the notification. */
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
  verifyProof(key: string, message: string, proof: string): boolean;
  copyCookies(from: string, to: string): boolean;
  addListener(event: 'onShare', listener: (e: { text: string }) => void): { remove(): void };
}

const native = requireOptionalNativeModule<NativeBits>('PrismsNative');

/** The running timer's notification: a clock Android ticks by itself. */
export const showLive = (options: LiveOptions): boolean => native?.showLive(options) ?? false;
export const hideLive = (): void => native?.hideLive();

/** Text shared into the app when it was launched by "Share → Prisms" (read once). */
export const takeSharedText = (): string | null => native?.takeSharedText() ?? null;
/** …and while it was already open. Returns the unsubscribe. */
export function onShare(listener: (text: string) => void): () => void {
  const sub = native?.addListener('onShare', (e) => listener(e.text));
  return () => sub?.remove();
}

/** The launcher icon's long-press menu. */
export const setShortcuts = (items: ShortcutSpec[]): boolean => native?.setShortcuts(items) ?? false;

/** The local networks this phone is on: its address there and the network's size, `192.168.1.24/24`. */
export const lanAddresses = (): string[] => native?.lanAddresses() ?? [];
/** Shout on them, and hear who answers: `192.168.1.20:8787`. */
export const discover = async (port: number, call: string, ms: number): Promise<string[]> => (await native?.discover(port, call, ms)) ?? [];
/** Which of these addresses take a connection. Ends soon after the first does, so ask again about the others when that is not the one. */
export const knock = async (hosts: string[], port: number, ms: number): Promise<string[]> => (await native?.knock(hosts, port, ms)) ?? [];
/** Whether `proof` signs `message` with the private half of `key`. */
export const verifyProof = (key: string, message: string, proof: string): boolean => native?.verifyProof(key, message, proof) ?? false;
/** Take the sign-in along to the same server's new address. */
export const copyCookies = (from: string, to: string): boolean => native?.copyCookies(from, to) ?? false;
