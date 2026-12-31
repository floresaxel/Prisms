import { createSocket, type Socket } from 'node:dgram';
import { once } from 'node:events';
import { describe, expect, it } from 'vitest';

// @ts-expect-error a plain script, no types
import { advertise, announcement, answerTo, oneLabel, readQuery, sameNetwork, SERVICE } from '../../../scripts/phone-mdns.mjs';

const ME = { name: 'Homebox', host: 'prisms-abc-8787', port: 8787, address: '192.168.1.20' };
const PTR = 12;
const [A, TXT, AAAA, SRV, ANY] = [1, 16, 28, 33, 255];

const name = (dotted: string): Buffer => Buffer.concat([...dotted.split('.').map((l) => Buffer.concat([Buffer.from([Buffer.byteLength(l)]), Buffer.from(l)])), Buffer.from([0])]);
const u16 = (...ns: number[]): Buffer => Buffer.concat(ns.map((n) => Buffer.from([n >> 8, n & 255])));

/** A question the way a phone writes it. */
const ask = (qs: [string, number, number?][], { id = 0, flags = 0, known = Buffer.alloc(0), knownCount = 0 } = {}): Buffer =>
  Buffer.concat([u16(id, flags, qs.length, knownCount, 0, 0), ...qs.map(([n, type, cls = 1]) => Buffer.concat([name(n), u16(type, cls)])), known]);

interface Rec {
  name: string;
  type: number;
  flush: boolean;
  ttl: number;
  data: Buffer;
}

/** Reads an answer back with rules of its own, not with the code that wrote it. */
function readAnswer(p: Buffer): { id: number; questions: number; records: Rec[] } {
  let at = 12;
  const readName = (): string => {
    const labels: string[] = [];
    for (let n = p[at++]!; n > 0; n = p[at++]!) {
      labels.push(p.toString('utf8', at, at + n));
      at += n;
    }
    return labels.join('.');
  };
  const questions = p.readUInt16BE(4);
  for (let i = 0; i < questions; i++) {
    readName();
    at += 4;
  }
  const records: Rec[] = [];
  for (let i = p.readUInt16BE(6) + p.readUInt16BE(8) + p.readUInt16BE(10); i > 0; i--) {
    const n = readName();
    const [type, cls, ttl, size] = [p.readUInt16BE(at), p.readUInt16BE(at + 2), p.readUInt32BE(at + 4), p.readUInt16BE(at + 8)];
    records.push({ name: n, type, flush: (cls & 0x8000) !== 0, ttl, data: p.subarray(at + 10, at + 10 + size) });
    at += 10 + size;
  }
  expect(at, 'nothing is left over').toBe(p.length);
  return { id: p.readUInt16BE(0), questions, records };
}
const answer = (q: Buffer, direct = false) => {
  const bytes = answerTo(readQuery(q), ME, direct) as Buffer | null;
  return bytes === null ? null : readAnswer(bytes);
};

describe('what an iPhone asks', () => {
  it('who has Prisms: everything it needs comes in the one answer', () => {
    const { records, id, questions } = answer(ask([[SERVICE, PTR]]))!;
    expect([id, questions]).toEqual([0, 0]);
    const [ptr, srv, txt, a] = records as [Rec, Rec, Rec, Rec];
    expect([ptr.name, ptr.type, ptr.flush]).toEqual(['_prisms._tcp.local', PTR, false]);
    expect(ptr.data).toEqual(name('Homebox._prisms._tcp.local'));
    expect([srv.name, srv.type, srv.flush]).toEqual(['Homebox._prisms._tcp.local', SRV, true]);
    expect(srv.data.readUInt16BE(4)).toBe(8787);
    expect(srv.data.subarray(6)).toEqual(name('prisms-abc-8787.local'));
    // an empty TXT record is one empty string, not nothing
    expect([txt.type, [...txt.data]]).toEqual([TXT, [0]]);
    expect([a.name, a.type, [...a.data]]).toEqual(['prisms-abc-8787.local', A, [192, 168, 1, 20]]);
  });

  it('where that is, one thing at a time', () => {
    expect(answer(ask([['homebox._PRISMS._tcp.local', SRV]]))!.records[0]!.type).toBe(SRV);
    expect(answer(ask([['Homebox._prisms._tcp.local', ANY]]))!.records.slice(0, 2).map((r) => r.type)).toEqual([SRV, TXT]);
    expect(answer(ask([['prisms-abc-8787.local', A]]))!.records[0]!.type).toBe(A);
    // no IPv6: said at once, so nobody waits for one
    expect(answer(ask([['prisms-abc-8787.local', AAAA]]))!.records[0]!.type).toBe(47);
  });

  it('nothing it is not asked', () => {
    for (const q of [ask([['_airplay._tcp.local', PTR]]), ask([['Other._prisms._tcp.local', SRV]]), ask([[SERVICE, SRV]]), ask([[SERVICE, PTR, 3]])]) expect(answer(q)).toBeNull();
  });

  it('keeps quiet to a phone that has just heard it', () => {
    const heard = (ttl: number) => {
      const to = name('Homebox._prisms._tcp.local');
      return Buffer.concat([name(SERVICE), u16(PTR, 1, 0, ttl, to.length), to]);
    };
    expect(answer(ask([[SERVICE, PTR]], { known: heard(110), knownCount: 1 }))).toBeNull();
    expect(answer(ask([[SERVICE, PTR]], { known: heard(20), knownCount: 1 }))).not.toBeNull();
  });

  it('understands a name written the short way', () => {
    // the second question's name is "Homebox" and then "as in the first one"
    const first = ask([[SERVICE, PTR]]);
    first.writeUInt16BE(2, 4);
    const query = readQuery(Buffer.concat([first, Buffer.from([7]), Buffer.from('Homebox'), u16(0xc00c, SRV, 0x8001)]));
    expect(query.questions[1]).toMatchObject({ labels: ['Homebox', '_prisms', '_tcp', 'local'], type: SRV, cls: 1, unicast: true });
  });
});

describe('what it does not take', () => {
  it('answers of others, and packets that make no sense', () => {
    expect(readQuery(announcement(ME))).toBeNull();
    expect(readQuery(ask([[SERVICE, PTR]], { flags: 0x2800 }))).toBeNull();
    const whole = ask([[SERVICE, PTR]]);
    for (let n = 0; n < whole.length; n++) expect(readQuery(whole.subarray(0, n)), `${n} bytes`).toBeNull();
    // a name that says it goes on where it is, and one that points ahead
    for (const to of [12, 40]) expect(readQuery(Buffer.concat([u16(0, 0, 1, 0, 0, 0), u16(0xc000 | to, PTR, 1)]))).toBeNull();
  });
});

describe('what a stranger can make it do', () => {
  it('reads no name longer than a name can be, and no packet longer than a packet', () => {
    const long = Array.from({ length: 5 }, () => 'x'.repeat(60)).join('.');
    expect(readQuery(ask([[long, PTR]]))).toBeNull();
    expect(readQuery(Buffer.concat([ask([[SERVICE, PTR]]), Buffer.alloc(9000)]))).toBeNull();
    expect(readQuery(ask([[Array.from({ length: 4 }, () => 'x'.repeat(60)).join('.'), PTR]]))).not.toBeNull();
  });

  it('gives no answer that grows with the question', () => {
    const many = ask(Array.from({ length: 100 }, () => [SERVICE, PTR] as [string, number]));
    expect(answerTo(readQuery(many), ME, true)).toBeNull();
    expect((answerTo(readQuery(many), ME) as Buffer).length).toBeLessThan(400);
  });
});

describe('names and networks', () => {
  it('cuts a long name between characters', () => {
    expect(oneLabel('Homebox')).toBe('Homebox');
    expect(oneLabel('')).toBe('Prisms');
    expect(Buffer.byteLength(oneLabel('é'.repeat(40)))).toBe(62);
    // a dot in a computer's name is part of it
    const bytes = answerTo(readQuery(ask([[SERVICE, PTR]])), { ...ME, name: 'my.pc' }) as Buffer;
    expect(readAnswer(bytes).records[0]!.data[0]).toBe(5);
  });

  it('answers a network with the address it has there', () => {
    expect(sameNetwork('192.168.1.77', '192.168.1.20', '255.255.255.0')).toBe(true);
    expect(sameNetwork('192.168.2.77', '192.168.1.20', '255.255.255.0')).toBe(false);
    expect(sameNetwork('192.168.2.77', '192.168.1.20', '255.255.252.0')).toBe(true);
    expect(sameNetwork('fe80::1', '192.168.1.20', '255.255.255.0')).toBe(false);
  });
});

const lo = { lo: [{ family: 'IPv4', internal: false, address: '127.0.0.1', netmask: '255.0.0.0' }] };
const anyPort = () => 20_000 + Math.floor(Math.random() * 20_000);
const ON = { name: 'Homebox', host: 'prisms-abc-8787', port: 8787, isPrivate: () => true };

describe('on a real socket', () => {
  it('lives through a moment in which the computer cannot say what networks it is on', () => {
    const service = advertise({ ...ON, mdnsPort: anyPort(), interfaces: () => { throw new Error('uv_interface_addresses returned EAGAIN'); } });
    service.close();
  });

  it('says the same thing to everyone once a second at most', async () => {
    const port = anyPort();
    const service = advertise({ ...ON, interfaces: () => lo, mdnsPort: port, rateLimitMs: 120, announceDelayMs: 120, jitterMs: 10 });
    const phone: Socket = createSocket({ type: 'udp4', reuseAddr: true });
    let heard = 0;
    try {
      phone.on('message', (m) => void (readAnswer(m).questions === 0 && heard++));
      phone.bind(port);
      await once(phone, 'listening');
      phone.addMembership('224.0.0.251', '127.0.0.1');
      phone.setMulticastInterface('127.0.0.1');
      phone.setMulticastLoopback(true);
      await new Promise((r) => setTimeout(r, 180));
      heard = 0;
      // its own questions come back to it as well: only answers are counted
      phone.removeAllListeners('message');
      phone.on('message', (m) => void ((m.readUInt16BE(2) & 0x8000) !== 0 && heard++));
      for (let i = 0; i < 40; i++) phone.send(ask([[SERVICE, PTR]]), port, '224.0.0.251');
      await new Promise((r) => setTimeout(r, 100));
      // (0 where the machine that runs this has no multicast on its loopback)
      expect(heard).toBeLessThanOrEqual(1);
    } finally {
      service.close();
      phone.close();
    }
  });

  it('answers who asks it directly, the plain DNS way', async () => {
    const port = anyPort();
    const service = advertise({ ...ON, interfaces: () => lo, mdnsPort: port });
    const phone: Socket = createSocket('udp4');
    try {
      phone.bind(0, '127.0.0.1');
      await once(phone, 'listening');
      const heard = once(phone, 'message');
      const again = setInterval(() => phone.send(ask([[SERVICE, PTR]], { id: 77 }), port, '127.0.0.1'), 50);
      const [bytes] = (await heard.finally(() => clearInterval(again))) as [Buffer];
      const { id, questions, records } = readAnswer(bytes);
      expect([id, questions]).toEqual([77, 1]);
      expect(records.every((r) => !r.flush && r.ttl <= 10)).toBe(true);
      expect([...records.find((r) => r.type === A)!.data]).toEqual([127, 0, 0, 1]);
    } finally {
      service.close();
      phone.close();
    }
  });
});
