import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The network the phone is on: who hears its call, who opens the door, which key they have and what they say. */
const net = {
  hears: [] as string[],
  opens: [] as string[],
  there: {} as Record<string, { key: string; body: string }>,
  knocks: [] as string[][],
  trusted: [] as (string | null)[],
  copied: [] as [string, string][],
};
/** The phone's keystore. */
const vault = new Map<string, string>();

vi.mock('../modules/prisms-native', () => ({
  lanAddresses: () => ['192.168.1.24/24'],
  discover: async () => net.hears,
  // like the real one: whoever opens first ends the wait
  knock: async (hosts: string[]) => {
    net.knocks.push(hosts);
    return hosts.filter((h) => net.opens.includes(h)).slice(0, 1);
  },
  identify: async (host: string) => net.there[host] ?? null,
  trustComputer: (key: string | null) => void net.trusted.push(key),
  copyCookies: (from: string, to: string) => (net.copied.push([from, to]), true),
}));
vi.mock('../src/secure-storage', () => ({
  mobileSecureStorage: {
    get: async (k: string) => vault.get(k) ?? null,
    set: async (k: string, v: string) => void vault.set(k, v),
    delete: async (k: string) => void vault.delete(k),
  },
}));

let server: typeof import('../src/session/server');
const prefs = new Map<string, string>();
const fetched: string[] = [];

/** A computer with Prisms: the key it made the connection with is the one it says it has. */
const prisms = (id: string, name = id) => ({ key: id, body: JSON.stringify({ app: 'prisms', name, id }) });
const look = (search: Parameters<typeof server.findServer>[1] = {}) => server.findServer(new AbortController().signal, search);

beforeEach(async () => {
  Object.assign(net, { hears: [], opens: [], there: {}, knocks: [], trusted: [], copied: [] });
  vault.clear();
  prefs.clear();
  fetched.length = 0;
  vi.stubGlobal('localStorage', { getItem: (k: string) => prefs.get(k) ?? null, setItem: (k: string, v: string) => void prefs.set(k, v), removeItem: (k: string) => void prefs.delete(k) });
  // the phone's ordinary requests: only a server whose certificate the phone trusts anyway answers those here
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    fetched.push(`${init?.credentials ?? 'include'} ${url}`);
    if (!url.startsWith('https://prisms.example.com/')) throw new TypeError('Network request failed');
    return url.endsWith('/phone/hello') ? new Response('nothing here', { status: 404 }) : Response.json(null);
  });
  vi.resetModules();
  server = await import('../src/session/server');
});
afterEach(() => vi.unstubAllGlobals());

describe('finding the computer', () => {
  it('takes the one that answers the call, without knocking anywhere', async () => {
    net.hears = ['192.168.1.20:8787'];
    net.there['192.168.1.20'] = prisms('mine', 'Homebox');
    expect(await look()).toEqual({ origin: 'https://192.168.1.20:8787', name: 'Homebox', id: 'mine' });
    expect(net.knocks).toEqual([]);
  });

  it('V-28: does not knock at every door of the network unless asked to', async () => {
    net.opens = ['192.168.1.200'];
    net.there['192.168.1.200'] = prisms('mine');
    expect(await look()).toBeNull();
    expect(net.knocks).toEqual([]);

    expect((await look({ everywhere: true }))?.origin).toBe('https://192.168.1.200:8787');
    expect(net.knocks[0]).toHaveLength(253);
    expect(net.knocks[0]).not.toContain('192.168.1.24');
  });

  it('goes on past another program on the same port', async () => {
    net.opens = ['192.168.1.25', '192.168.1.60'];
    net.there['192.168.1.25'] = { key: 'x', body: JSON.stringify({ app: 'something else' }) };
    net.there['192.168.1.60'] = prisms('mine');
    expect((await look({ everywhere: true }))?.origin).toBe('https://192.168.1.60:8787');
  });

  it("looks for this phone's own computer only, once it knows one", async () => {
    net.hears = ['192.168.1.30:8787'];
    net.opens = ['192.168.1.30', '192.168.1.60'];
    net.there['192.168.1.30'] = prisms("a flatmate's");
    net.there['192.168.1.60'] = prisms('mine');
    expect((await look({ id: 'mine', everywhere: true }))?.origin).toBe('https://192.168.1.60:8787');
  });

  it('V-09: believes no one who says they are it over a connection made with another key', async () => {
    net.hears = ['192.168.1.30:8787'];
    net.there['192.168.1.30'] = { key: 'somebody', body: prisms('mine').body };
    expect(await look({ id: 'mine' })).toBeNull();
    // nor as a stranger: there would be no code to compare
    expect(await look()).toBeNull();
  });

  it('passes over one that was turned down', async () => {
    net.hears = ['192.168.1.30:8787', '192.168.1.60:8787'];
    net.there['192.168.1.30'] = prisms('a stranger');
    net.there['192.168.1.60'] = prisms('mine');
    expect((await look())?.id).toBe('a stranger');
    expect((await look({ not: new Set(['a stranger']) }))?.id).toBe('mine');
  });

  it('is not led astray by what answers the call', async () => {
    net.hears = ['evil.example\\.local:8787', '8.8.8.8:99999', '192.168.1.20:8787'];
    net.there['192.168.1.20'] = prisms('mine', 'Home\u202e\u0000box'.padEnd(80, 'x'));
    const found = await look();
    expect(found).toMatchObject({ origin: 'https://192.168.1.20:8787', id: 'mine' });
    expect(found!.name).toMatch(/^Homeboxx{33}$/);
  });

  it('says so when there is nobody, and stops when no longer wanted', async () => {
    expect(await look({ everywhere: true })).toBeNull();
    const over = new AbortController();
    over.abort();
    net.hears = ['192.168.1.20:8787'];
    net.there['192.168.1.20'] = prisms('mine');
    expect(await server.findServer(over.signal)).toBeNull();
  });
});

describe('asking an address', () => {
  it('goes by the key at home, and sends no sign-in along', async () => {
    net.there['192.168.1.20'] = prisms('mine', 'Homebox');
    expect(await server.checkServer('https://192.168.1.20:8787')).toEqual({ kind: 'ok', computer: { origin: 'https://192.168.1.20:8787', name: 'Homebox', id: 'mine' } });
    expect(fetched).toEqual([]);
    expect(await server.checkServer('https://192.168.1.21:8787')).toEqual({ kind: 'unreachable' });
    expect(fetched.every((f) => f.startsWith('omit '))).toBe(true);
  });

  it('and by the certificate on the internet', async () => {
    expect(await server.checkServer('https://prisms.example.com')).toEqual({ kind: 'ok', computer: { origin: 'https://prisms.example.com', name: null, id: null } });
    expect(await server.checkServer('https://evil.example.com')).toEqual({ kind: 'unreachable' });
  });
});

describe('the computer this phone is paired with', () => {
  const home = { origin: 'https://192.168.1.20:8787', name: 'Homebox', id: 'mine' };

  it('V-18: is remembered in the keystore, and trusted from the start', async () => {
    await server.loadServer();
    expect(server.getServer()).toBeNull();
    server.pairWith(home);
    expect(server.getServer()).toBe(home.origin);
    await vi.waitFor(() => expect(vault.get('prisms.server.who')).toBe('{"name":"Homebox","id":"mine"}'));
    expect(vault.get('prisms.server')).toBe(home.origin);
    expect([...prefs.keys()]).toEqual([]);

    vi.resetModules();
    const next = await import('../src/session/server');
    net.trusted = [];
    await next.loadServer();
    expect([next.getServer(), next.pairedId(), net.trusted]).toEqual([home.origin, 'mine', ['mine']]);
  });

  it('is taken over from an app that kept it with the preferences and spoke plain http', async () => {
    prefs.set('prisms.server', 'http://192.168.1.20:8787');
    prefs.set('prisms.server.who', '{"name":"Homebox","id":"mine"}');
    await server.loadServer();
    expect([server.getServer(), server.pairedId(), net.trusted]).toEqual([home.origin, 'mine', ['mine']]);
    expect([...prefs.keys()]).toEqual([]);
    expect(vault.get('prisms.server')).toBe(home.origin);
  });

  it('takes its sign-in along to a new address, and to nobody else', () => {
    server.pairWith(home);
    server.pairWith({ ...home, origin: 'https://192.168.1.44:8787' });
    expect(net.copied).toEqual([[home.origin, 'https://192.168.1.44:8787']]);
    server.pairWith({ origin: 'https://192.168.1.50:8787', name: 'Homebox', id: 'another' });
    server.pairWith({ origin: 'https://prisms.example.com', name: null, id: null });
    expect(net.copied).toHaveLength(1);
    expect(net.trusted).toEqual(['mine', 'mine', 'another', null]);
  });

  it('V-09: is never moved to an address without encryption', () => {
    server.pairWith(home);
    server.pairWith({ ...home, origin: 'http://192.168.1.44:8787' });
    expect(server.getServer()).toBe(home.origin);
    expect(net.copied).toEqual([]);
  });
});
