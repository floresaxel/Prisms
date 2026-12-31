/**
 * The computer this phone is paired with: remembered, checked, and found again
 * when its address changes.
 *
 * A laptop has another address on every network, so a phone knows its computer
 * by more than that: by a key the computer made for itself (scripts/phone-tls.mjs).
 * Every connection is encrypted under that key, so whoever answers has shown that
 * they hold it, and someone who only passes the bytes along can read none of them.
 * When the computer stops answering, the phone calls out on the network it is on.
 * The one with that key is used at its new address and is given the sign-in;
 * anyone else gets nothing.
 *
 * What it is paired with is kept in the phone's keystore, not with the preferences:
 * it decides whom the sign-in is given to (V-18).
 */
import { useSyncExternalStore } from 'react';

import { copyCookies, discover, identify, knock, lanAddresses, trustComputer } from '../../modules/prisms-native';
import { mobileSecureStorage } from '../secure-storage';
import { GATEWAY_PORT, hostAndPort, isPrivateHost, neighbours, parseAddress } from './address';

const KEY = 'prisms.server';
const WHO = 'prisms.server.who';

export interface Computer {
  origin: string;
  /** What it calls itself. A real deployment, without the gateway, says nothing. */
  name: string | null;
  /** Its key, only when the connection was made with it. */
  id: string | null;
}

/** Baked in when the app is built for one server, so the first launch only asks who they are. */
const BUILT_IN = (() => {
  const parsed = parseAddress(process.env.EXPO_PUBLIC_SERVER_URL ?? '');
  return parsed.ok ? parsed.origin : null;
})();

const NOBODY = { origin: null, name: null, id: null };
let paired: { origin: string | null; name: string | null; id: string | null } = NOBODY;

const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);
function read(origin: string | null, who: string | null): typeof paired {
  const parsed = parseAddress(origin ?? '');
  if (!parsed.ok) return NOBODY;
  try {
    const w = JSON.parse(who ?? 'null') as { name?: unknown; id?: unknown } | null;
    return { origin: parsed.origin, name: text(w?.name), id: text(w?.id) };
  } catch {
    return { origin: parsed.origin, name: null, id: null };
  }
}

const keep = async (): Promise<void> => {
  await mobileSecureStorage.set(KEY, paired.origin ?? '');
  await mobileSecureStorage.set(WHO, JSON.stringify({ name: paired.name, id: paired.id }));
};

/** Read who this phone is paired with. Once, at startup, before anything is asked of the server. */
export async function loadServer(): Promise<void> {
  const origin = await mobileSecureStorage.get(KEY);
  if (origin !== null) paired = read(origin, await mobileSecureStorage.get(WHO));
  else if (localStorage.getItem(KEY) !== null) {
    // an app from before this kept it with the preferences, and spoke plain http: the same computer
    // answers at the same address and port with TLS, under the key it was known by already
    paired = read(localStorage.getItem(KEY), localStorage.getItem(WHO));
    await keep();
  }
  localStorage.removeItem(KEY);
  localStorage.removeItem(WHO);
  trustComputer(paired.id);
  for (const l of listeners) l();
}

export const getServer = (): string | null => paired.origin ?? BUILT_IN;
export const pairedId = (): string | null => paired.id;

export const useServer = (): string | null => useSyncExternalStore(subscribe, getServer);
export const useServerName = (): string | null => useSyncExternalStore(subscribe, () => paired.name);

/**
 * Talk to this computer from now on. When it is the one this phone already knows
 * (the connection was made with its key), only its address is new and the sign-in
 * goes along.
 */
export function pairWith(next: Computer): void {
  // V-09: nothing goes anywhere unencrypted, whoever asks
  if (!next.origin.startsWith('https://')) return;
  const before = getServer();
  if (before !== null && before !== next.origin && next.id !== null && next.id === paired.id) copyCookies(before, next.origin);
  paired = { origin: next.origin, name: next.name, id: next.id };
  trustComputer(next.id);
  void keep().catch(() => undefined); // it is asked for again after a restart
  for (const l of listeners) l();
}

/** Everything the app talks to, off the one address. */
export const endpointsOf = (origin: string) => ({ apiBaseUrl: origin, powersyncUrl: `${origin}/powersync` });

/** `fetch` that gives up: a computer that is off answers nothing at all. */
export async function fetchWithin(ms: number, url: string, init?: RequestInit): Promise<Response> {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: abort.signal });
  } finally {
    clearTimeout(timer);
  }
}

/** What a gateway says of itself; null when it isn't one. A name is only shown, and anyone can send one. */
function hello(body: string): { name: string | null; id: string | null } | null {
  try {
    const said = JSON.parse(body) as { app?: unknown; name?: unknown; id?: unknown } | null;
    if (said?.app !== 'prisms') return null;
    // eslint-disable-next-line no-control-regex
    return { name: text(said.name)?.replace(/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e]/g, '').slice(0, 40) || null, id: text(said.id) };
  } catch {
    return null;
  }
}

/**
 * Ask an address whether Prisms is there and which key it has. No sign-in goes along:
 * the key is not known to be anyone's yet.
 */
async function meet(origin: string, ms: number): Promise<Computer | null> {
  const { host, port } = hostAndPort(origin);
  const seen = await identify(host, port, ms);
  const said = seen === null ? null : hello(seen.body);
  // under a certificate of another kind (one Tailscale made, say) it is a server like any other: see checkServer
  return said === null ? null : { origin, name: said.name, id: said.id !== null && said.id === seen!.key ? seen!.key : null };
}

export type ServerCheck =
  /** Prisms answered. */
  | { kind: 'ok'; computer: Computer }
  /** Something answered, but it isn't Prisms. */
  | { kind: 'other' }
  | { kind: 'unreachable' };

export async function checkServer(origin: string, ms = 5000): Promise<ServerCheck> {
  if (isPrivateHost(hostAndPort(origin).host)) {
    const computer = await meet(origin, ms);
    if (computer !== null && computer.id !== null) return { kind: 'ok', computer };
  }
  // no key of its own to know it by: then its certificate has to be one the phone trusts anyway
  try {
    const greeting = await fetchWithin(ms, `${origin}/phone/hello`, { credentials: 'omit' });
    const said = greeting.ok ? hello(await greeting.text()) : null;
    if (said) return { kind: 'ok', computer: { origin, name: said.name, id: null } };
    // a deployment without the phone gateway: its API answers for it
    const session = await fetchWithin(ms, `${origin}/api/auth/get-session`, { credentials: 'omit' });
    const type = session.headers.get('content-type') ?? '';
    return session.status < 500 && type.includes('json') ? { kind: 'ok', computer: { origin, name: null, id: null } } : { kind: 'other' };
  } catch {
    return { kind: 'unreachable' };
  }
}

/** What the gateway listens for. */
const CALL = 'prisms?';
const CALL_MS = 1_200;
const ANSWER_MS = 4_000;
/** Long enough for Android to repeat a question that got lost on the way. */
const KNOCK_MS = 2_200;
const KNOCK_AT_ONCE = 256;

export interface Search {
  /** Only this very computer will do. Without it, the first that says it runs Prisms and has a key. */
  id?: string | null;
  /** Computers that were turned down. */
  not?: ReadonlySet<string>;
  /**
   * When nobody hears the call, knock at every address of the network. A thousand doors
   * in a row looks like an attack to whoever runs that network, so only when the user
   * asked for it (V-28).
   */
  everywhere?: boolean;
}

/** Look for the computer on the network this phone is on. */
export async function findServer(signal: AbortSignal, { id = null, not, everywhere = false }: Search = {}): Promise<Computer | null> {
  const ask = async (at: string): Promise<Computer | null> => {
    const parsed = parseAddress(`https://${at}`);
    if (!parsed.ok) return null;
    const c = await meet(parsed.origin, ANSWER_MS);
    return c === null || c.id === null || not?.has(c.id) || (id !== null && c.id !== id) ? null : c;
  };
  // a computer that hears the call answers at once
  for (const at of await discover(GATEWAY_PORT, CALL, CALL_MS)) {
    if (signal.aborted) return null;
    const c = await ask(at);
    if (c) return signal.aborted ? null : c;
  }
  if (!everywhere) return null;
  // some routers keep such calls to themselves: knock at every address, nearest numbers first
  const server = getServer();
  const last = server === null ? null : hostAndPort(server).host;
  let hosts = [...new Set([...(last !== null && /^[\d.]+$/.test(last) ? [last] : []), ...lanAddresses().flatMap(neighbours)])];
  while (hosts.length > 0 && !signal.aborted) {
    const open = await knock(hosts.slice(0, KNOCK_AT_ONCE), GATEWAY_PORT, KNOCK_MS);
    for (const host of open) {
      if (signal.aborted) return null;
      const c = await ask(`${host}:${GATEWAY_PORT}`);
      if (c) return signal.aborted ? null : c;
    }
    // nobody there: on to the next ones. Somebody else there: the others have not all been heard yet
    hosts = open.length === 0 ? hosts.slice(KNOCK_AT_ONCE) : hosts.filter((h) => !open.includes(h));
  }
  return null;
}
