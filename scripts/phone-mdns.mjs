/**
 * Bonjour for the phone gateway: how an iPhone finds this computer.
 *
 * An Android phone shouts on the network and the gateway answers (`answerCalls`
 * in phone-gateway.mjs). iOS lets no app do that without Apple's written
 * permission, but every app may ask the system who offers a service it names in
 * its Info.plist. So this answers that question for `_prisms._tcp`, and nothing
 * else: just enough multicast DNS (RFC 6762, 6763) for one service, IPv4, with
 * no package. Nothing depends on it either: a phone that hears no answer knocks
 * at every address in turn.
 *
 * It says no more than the gateway does to anyone who asks: this computer's
 * name, and the address and port Prisms is at. Who it really is, the phone finds
 * out afterwards (`/phone/hello`).
 */
import { createSocket } from 'node:dgram';
import { networkInterfaces } from 'node:os';

export const SERVICE = '_prisms._tcp.local';
const GROUP = '224.0.0.251';
const MDNS_PORT = 5353;

const TYPE = { A: 1, PTR: 12, TXT: 16, SRV: 33, NSEC: 47, ANY: 255 };
/** Class IN; the top bit means "only this from now on" in an answer, "tell just me" in a question. */
const IN = 1;
const TOP = 0x8000;
/** Seconds a phone may remember an answer. Short: a laptop moves between networks. */
const KEEP = 120;
/** For who asks without speaking mDNS itself (RFC 6762 §6.7). */
const KEEP_BRIEFLY = 10;

// ── the wire format (pure; tested in apps/mobile/test/mdns.test.ts) ──────────

const labelsOf = (labels) =>
  Buffer.concat([
    ...labels.map((label) => {
      const bytes = Buffer.from(label);
      return Buffer.concat([Buffer.from([bytes.length]), bytes]);
    }),
    Buffer.from([0]),
  ]);

/** As much of a name as fits in one label (63 bytes), never half a character. */
export function oneLabel(name) {
  let out = '';
  for (const c of name) {
    if (Buffer.byteLength(out + c) > 63) break;
    out += c;
  }
  return out.trim() || 'Prisms';
}

/** The labels of the name at `at`, and where what follows it starts. Throws on anything malformed. */
function readName(packet, at) {
  const labels = [];
  let end = null;
  let size = 1;
  for (let left = 128; left > 0; left--) {
    const length = packet.readUInt8(at);
    if (length === 0) return { labels, end: end ?? at + 1 };
    if ((length & 0xc0) === 0xc0) {
      // "the rest is as over there": only ever backwards, so it can't go round in circles
      const to = packet.readUInt16BE(at) & 0x3fff;
      if (to >= at) throw new RangeError('a name that points forwards');
      end ??= at + 2;
      at = to;
      continue;
    }
    size += 1 + length;
    if (length > 63 || size > 255 || at + 1 + length > packet.length) throw new RangeError('a name that is too long');
    labels.push(packet.toString('utf8', at + 1, at + 1 + length));
    at += 1 + length;
  }
  throw new RangeError('a name without an end');
}

const nameKey = (labels) => labels.map((l) => l.toLowerCase().replaceAll('.', '\\.')).join('.');

/** What a packet asks, and what its sender knows already. Null when it is no question, or not one that can be read. */
export function readQuery(packet) {
  // none is longer (RFC 6762 §17)
  if (packet.length > 9000) return null;
  try {
    const flags = packet.readUInt16BE(2);
    // the top bit marks an answer; the next four are the kind of question, 0 for the usual one
    if ((flags & 0xf800) !== 0) return null;
    let at = 12;
    const questions = [];
    for (let i = packet.readUInt16BE(4); i > 0; i--) {
      const { labels, end } = readName(packet, at);
      const cls = packet.readUInt16BE(end + 2);
      questions.push({ labels, key: nameKey(labels), type: packet.readUInt16BE(end), cls: cls & ~TOP, unicast: (cls & TOP) !== 0 });
      at = end + 4;
    }
    const known = [];
    for (let i = packet.readUInt16BE(6); i > 0; i--) {
      const { labels, end } = readName(packet, at);
      const type = packet.readUInt16BE(end);
      const size = packet.readUInt16BE(end + 8);
      if (end + 10 + size > packet.length) return null;
      if (type === TYPE.PTR) known.push({ key: nameKey(labels), to: nameKey(readName(packet, end + 10).labels), ttl: packet.readUInt32BE(end + 4) });
      at = end + 10 + size;
    }
    return { id: packet.readUInt16BE(0), questions, known };
  } catch {
    return null;
  }
}

/** The records that describe this computer at `me.address`. */
function recordsOf(me) {
  const service = SERVICE.split('.');
  const instance = [oneLabel(me.name), ...service];
  const host = [me.host, 'local'];
  const srv = Buffer.alloc(6);
  srv.writeUInt16BE(me.port, 4);
  const hostName = labelsOf(host);
  return {
    // shared: other computers may answer the same question
    ptr: { labels: service, type: TYPE.PTR, own: false, data: labelsOf(instance) },
    srv: { labels: instance, type: TYPE.SRV, own: true, data: Buffer.concat([srv, hostName]) },
    txt: { labels: instance, type: TYPE.TXT, own: true, data: Buffer.from([0]) },
    a: { labels: host, type: TYPE.A, own: true, data: Buffer.from(me.address.split('.').map(Number)) },
    // "there is an A and nothing else": saves the phone waiting for an IPv6 address
    nsec: { labels: host, type: TYPE.NSEC, own: true, data: Buffer.concat([hostName, Buffer.from([0, 1, 0x40])]) },
  };
}

const recordBytes = ({ labels, type, own, data }, ttl, flush) => {
  const head = Buffer.alloc(10);
  head.writeUInt16BE(type, 0);
  head.writeUInt16BE(IN | (own && flush ? TOP : 0), 2);
  head.writeUInt32BE(ttl, 4);
  head.writeUInt16BE(data.length, 8);
  return Buffer.concat([labelsOf(labels), head, data]);
};

function packetOf({ id = 0, questions = [], answers, more = [], ttl = KEEP, flush = true }) {
  const head = Buffer.alloc(12);
  head.writeUInt16BE(id, 0);
  head.writeUInt16BE(0x8400, 2);
  head.writeUInt16BE(questions.length, 4);
  head.writeUInt16BE(answers.length, 6);
  head.writeUInt16BE(more.length, 10);
  const asked = questions.map(({ labels, type, cls }) => {
    const tail = Buffer.alloc(4);
    tail.writeUInt16BE(type, 0);
    tail.writeUInt16BE(cls, 2);
    return Buffer.concat([labelsOf(labels), tail]);
  });
  return Buffer.concat([head, ...asked, ...[...answers, ...more].map((r) => recordBytes(r, ttl, flush))]);
}

/**
 * The answer to a query, or null when it is about something else. `direct`: asked
 * from a port of its own, by something that doesn't speak mDNS, so the answer is
 * a plain DNS one.
 */
export function answerTo(query, me, direct = false) {
  // plain DNS asks one thing at a time, and the question is repeated in the answer: it must not grow with it
  if (direct && query.questions.length !== 1) return null;
  const r = recordsOf(me);
  const [service, instance, host] = [nameKey(r.ptr.labels), nameKey(r.srv.labels), nameKey(r.a.labels)];
  const answers = new Set();
  for (const { key, type, cls } of query.questions) {
    if (cls !== IN && cls !== 255) continue;
    const wants = (t) => type === t || type === TYPE.ANY;
    if (key === service && wants(TYPE.PTR)) {
      const heard = query.known.some((k) => k.key === service && k.to === instance && k.ttl >= KEEP / 2);
      if (!heard) answers.add(r.ptr);
    } else if (key === instance) {
      if (wants(TYPE.SRV)) answers.add(r.srv);
      if (wants(TYPE.TXT)) answers.add(r.txt);
    } else if (key === host) {
      answers.add(wants(TYPE.A) ? r.a : r.nsec);
    }
  }
  if (answers.size === 0) return null;
  // whoever asks for one of these asks for the next one right after
  const more = [r.srv, r.txt, r.a, r.nsec].filter((x) => !answers.has(x) && (x === r.a || x === r.nsec || answers.has(r.ptr)));
  return direct
    ? packetOf({ id: query.id, questions: query.questions, answers: [...answers], more, ttl: KEEP_BRIEFLY, flush: false })
    : packetOf({ answers: [...answers], more });
}

/** Said unasked when this computer joins a network, so that phones there drop its old address. */
export function announcement(me) {
  const r = recordsOf(me);
  return packetOf({ answers: [r.ptr, r.srv, r.txt, r.a], more: [r.nsec] });
}

// ── on the network ───────────────────────────────────────────────────────────

const asNumber = (ip) => ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);

/** Whether `ip` is on the network `address`/`netmask` is on. */
export function sameNetwork(ip, address, netmask) {
  if (![ip, address, netmask].every((x) => /^\d+\.\d+\.\d+\.\d+$/.test(x))) return false;
  const mask = asNumber(netmask);
  return (asNumber(ip) & mask) === (asNumber(address) & mask);
}

const LOOK_MS = 10_000;

/**
 * Answer on every network this computer is on, and follow it to new ones. `isPrivate`
 * keeps it off public ones. Returns the way to stop.
 */
export function advertise({ name, host, port, isPrivate, interfaces = networkInterfaces, mdnsPort = MDNS_PORT, rateLimitMs = 1000, announceDelayMs = 1000, jitterMs = 100 }) {
  /** One socket per address: each answers its own network with its own address. */
  const open = new Map();

  const leave = (address) => {
    const socket = open.get(address);
    open.delete(address);
    try {
      socket?.close();
    } catch {
      /* it closed itself */
    }
  };

  const join = ({ address, netmask }) => {
    const me = { name, host, port, address };
    const socket = createSocket({ type: 'udp4', reuseAddr: true });
    open.set(address, socket);
    const say = (packet, to = GROUP, at = mdnsPort) => {
      try {
        socket.send(packet, at, to, () => undefined);
      } catch {
        /* closed meanwhile */
      }
    };
    /** When each answer was last said to everyone, or will be: once a second at most (RFC 6762 §6). There are only a few different ones. */
    const said = new Map();
    const sayToAll = (answer) => {
      const what = answer.toString('latin1');
      const last = said.get(what) ?? -rateLimitMs;
      const now = performance.now();
      if (last > now) return;
      // others may answer the same question at the same moment: not all at once
      const at = Math.max(now + Math.min(20, jitterMs) + Math.random() * jitterMs, last + rateLimitMs);
      said.set(what, at);
      setTimeout(() => open.get(address) === socket && say(answer), at - now).unref();
    };
    socket.on('error', () => open.get(address) === socket && leave(address));
    socket.on('message', (packet, from) => {
      if (!sameNetwork(from.address, address, netmask)) return;
      const query = readQuery(packet);
      if (query === null) return;
      const direct = from.port !== mdnsPort;
      const answer = answerTo(query, me, direct);
      if (answer === null) return;
      if (direct) {
        say(answer, from.address, from.port);
        return;
      }
      // a phone's first question asks for the answer to itself; some routers only let the other kind through
      if (query.questions.every((q) => q.unicast)) say(answer, from.address, from.port);
      sayToAll(answer);
    });
    socket.bind(mdnsPort, () => {
      try {
        socket.addMembership(GROUP, address);
        socket.setMulticastInterface(address);
        socket.setMulticastTTL(255);
        // so that something on this very computer can find it too (the iOS simulator, a test)
        socket.setMulticastLoopback(true);
      } catch {
        leave(address);
        return;
      }
      say(announcement(me));
      setTimeout(() => open.get(address) === socket && say(announcement(me)), announceDelayMs).unref();
    });
  };

  let looked = Date.now();
  const look = () => {
    let all;
    try {
      all = Object.values(interfaces());
    } catch {
      // Windows can't say while an address is being handed out: the next look will do
      return;
    }
    const now = new Map(
      all
        .flatMap((list) => list ?? [])
        .filter((i) => i.family === 'IPv4' && !i.internal && isPrivate(i.address))
        .map((i) => [i.address, i]),
    );
    // the computer was asleep: its networks may have forgotten that it listens
    if (Date.now() - looked > 3 * LOOK_MS) for (const address of [...open.keys()]) leave(address);
    looked = Date.now();
    for (const address of [...open.keys()]) if (!now.has(address)) leave(address);
    for (const [address, i] of now) if (!open.has(address)) join(i);
  };
  look();
  const timer = setInterval(look, LOOK_MS);
  timer.unref();
  return {
    close() {
      clearInterval(timer);
      for (const address of [...open.keys()]) leave(address);
    },
  };
}
