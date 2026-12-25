import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/** The network the phone is on: who hears its call, who opens the door, and what they say. */
const net = {
  hears: [] as string[],
  opens: [] as string[],
  says: {} as Record<string, { app: string; name?: string; id?: string; proof?: string }>,
  knocks: [] as string[][],
};

vi.mock('../modules/prisms-native', () => ({
  lanAddresses: () => ['192.168.1.24/24'],
  discover: async () => net.hears,
  // like the real one: whoever opens first ends the wait
  knock: async (hosts: string[]) => {
    net.knocks.push(hosts);
    return hosts.filter((h) => net.opens.includes(h)).slice(0, 1);
  },
  verifyProof: (id: string, _message: string, proof: string) => proof === `signed by ${id}`,
  copyCookies: () => true,
}));

const { findServer } = await import('../src/session/server');

const prisms = (id: string, name = id) => ({ app: 'prisms', name, id, proof: `signed by ${id}` });
const look = (id: string | null = null) => findServer(new AbortController().signal, id);

beforeEach(() => {
  Object.assign(net, { hears: [], opens: [], says: {}, knocks: [] });
  const kept = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
  vi.stubGlobal('fetch', async (url: string) => {
    const host = new URL(url).hostname;
    if (!(host in net.says)) throw new TypeError('Network request failed');
    return Response.json(net.says[host]);
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('finding the computer', () => {
  it('takes the one that answers the call, without knocking anywhere', async () => {
    net.hears = ['192.168.1.20:8787'];
    net.says['192.168.1.20'] = prisms('mine', 'Homebox');
    expect(await look()).toEqual({ origin: 'http://192.168.1.20:8787', name: 'Homebox', id: 'mine' });
    expect(net.knocks).toEqual([]);
  });

  it('knocks at every other address when nobody hears the call', async () => {
    net.opens = ['192.168.1.200'];
    net.says['192.168.1.200'] = prisms('mine');
    expect((await look())?.origin).toBe('http://192.168.1.200:8787');
    expect(net.knocks[0]).toHaveLength(253);
    expect(net.knocks[0]).not.toContain('192.168.1.24');
  });

  it('goes on past another program on the same port', async () => {
    net.opens = ['192.168.1.25', '192.168.1.60'];
    net.says['192.168.1.25'] = { app: 'something else' };
    net.says['192.168.1.60'] = prisms('mine');
    expect((await look())?.origin).toBe('http://192.168.1.60:8787');
  });

  it("looks for this phone's own computer only, once it knows one", async () => {
    net.hears = ['192.168.1.30:8787'];
    net.opens = ['192.168.1.30', '192.168.1.60'];
    net.says['192.168.1.30'] = prisms("a flatmate's");
    net.says['192.168.1.60'] = prisms('mine');
    expect((await look('mine'))?.origin).toBe('http://192.168.1.60:8787');
  });

  it('believes no one who claims to be it without the proof', async () => {
    net.hears = ['192.168.1.30:8787'];
    net.says['192.168.1.30'] = { ...prisms('mine'), proof: 'signed by somebody' };
    expect(await look('mine')).toBeNull();
  });

  it('says so when there is nobody, and stops when no longer wanted', async () => {
    expect(await look()).toBeNull();
    const over = new AbortController();
    over.abort();
    net.hears = ['192.168.1.20:8787'];
    net.says['192.168.1.20'] = prisms('mine');
    expect(await findServer(over.signal)).toBeNull();
  });
});