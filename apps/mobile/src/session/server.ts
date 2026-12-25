/**
 * The computer this phone is paired with: remembered, checked, and found again
 * when its address changes.
 *
 * A laptop has another address on every network, so a phone knows its computer
 * by more than that: by a key the computer made for itself and can prove it
 * holds (scripts/phone-gateway.mjs). When the computer stops answering, the phone
 * calls out on the network it is on. Whoever proves to be that same computer is
 * used at its new address and is given the sign-in; anyone else gets nothing.
 */
import { useSyncExternalStore } from 'react';

import { copyCookies, discover, knock, lanAddresses, verifyProof } from '../../modules/prisms-native';
import { GATEWAY_PORT, neighbours, parseAddress } from './address';

const KEY = 'prisms.server';
const WHO = 'prisms.server.who';

export interface Computer {
  origin: string;
  /** What it calls itself. A real deployment, without the gateway, says nothing. */
  name: string | null;
  /** Its key, only when it has shown that it holds it. */
  id: string | null;
}

/** Baked in when the app is built for one server, so the first launch only asks who they are. */
const BUILT_IN = (() => {
  const parsed = parseAddress(process.env.EXPO_PUBLIC_SERVER_URL ?? '');
  return parsed.ok ? parsed.origin : null;
})();

const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

function who(): { name: string | null; id: string | null } {
  try {
    const w = JSON.parse(localStorage.getItem(WHO) ?? 'null') as { name?: unknown; id?: unknown } | null;
    return { name: typeof w?.name === 'string' ? w.name : null, id: typeof w?.id === 'string' ? w.id : null };
  } catch {
    return { name: null, id: null };
  }
}

export const getServer = (): string | null => localStorage.getItem(KEY) ?? BUILT_IN;
export const pairedId = (): string | null => who().id;

export const useServer = (): string | null => useSyncExternalStore(subscribe, getServer);
export const useServerName = (): string | null => useSyncExternalStore(subscribe, () => who().name);

/**
 * Talk to this computer from now on. When it has shown to be the one this phone
 * already knows, only its address is new and the sign-in goes along.
 */
export function pairWith(next: Computer): void {
  const before = getServer();
  if (before !== null && before !== next.origin && next.id !== null && next.id === who().id) copyCookies(before, next.origin);
  localStorage.setItem(KEY, next.origin);
  localStorage.setItem(WHO, JSON.stringify({ name: next.name, id: next.id }));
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

const newChallenge = (): string => [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Ask an address whether Prisms is there, and have it show who it is. */
async function hello(origin: string, ms: number): Promise<Computer | null> {
  const challenge = newChallenge();
  const res = await fetchWithin(ms, `${origin}/phone/hello?challenge=${challenge}`);
  const body = res.ok ? ((await res.json().catch(() => null)) as { app?: unknown; name?: unknown; id?: unknown; proof?: unknown } | null) : null;
  if (body?.app !== 'prisms') return null;
  const { id, proof } = body;
  const proven = typeof id === 'string' && typeof proof === 'string' && verifyProof(id, `prisms-phone\n${challenge}`, proof);
  return { origin, name: typeof body.name === 'string' ? body.name : null, id: proven ? id : null };
}

export type ServerCheck =
  /** Prisms answered. */
  | { kind: 'ok'; computer: Computer }
  /** Something answered, but it isn't Prisms. */
  | { kind: 'other' }
  | { kind: 'unreachable' };

export async function checkServer(origin: string, ms = 5000): Promise<ServerCheck> {
  try {
    const computer = await hello(origin, ms);
    if (computer) return { kind: 'ok', computer };
    // a deployment without the phone gateway: its API answers for it
    const session = await fetchWithin(ms, `${origin}/api/auth/get-session`);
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

/**
 * Look for the computer on the network this phone is on. With `id` only that very
 * computer will do; without one (the first time) the first that says it runs Prisms.
 */
export async function findServer(signal: AbortSignal, id: string | null = null): Promise<Computer | null> {
  const ask = async (at: string): Promise<Computer | null> => {
    try {
      const c = await hello(`http://${at}`, ANSWER_MS);
      return c !== null && (id === null || c.id === id) ? c : null;
    } catch {
      return null;
    }
  };
  // a computer that hears the call answers at once
  for (const at of await discover(GATEWAY_PORT, CALL, CALL_MS)) {
    if (signal.aborted) return null;
    const c = await ask(at);
    if (c) return signal.aborted ? null : c;
  }
  // some routers keep such calls to themselves: knock at every address, nearest numbers first
  const last = /^http:\/\/([\d.]+)/.exec(getServer() ?? '')?.[1];
  let hosts = [...new Set([...(last ? [last] : []), ...lanAddresses().flatMap(neighbours)])];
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
