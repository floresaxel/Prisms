import { createHash, createPublicKey, X509Certificate } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http, { type IncomingMessage, type Server } from 'node:http';
import https from 'node:https';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { connect as tlsConnect, type PeerCertificate, type TLSSocket } from 'node:tls';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// @ts-expect-error a plain script, no types
import { answerCalls, createGateway, isPrivateHostHeader, isPrivatePeer, lanAddresses, loadIdentity, originFor, phoneOf, routeFor } from '../../../scripts/phone-gateway.mjs';
// @ts-expect-error a plain script, no types
import { computerCode as codeOnComputer, namesOf, selfSigned } from '../../../scripts/phone-tls.mjs';
import { computerCode } from '../src/session/computer-code';

describe('who gets an answer', () => {
  it('only machines on a private network', () => {
    for (const a of ['127.0.0.1', '::1', '::ffff:192.168.20.20', '192.168.1.4', '10.1.2.3', '172.20.0.1', '100.100.1.1', 'fe80::1%12', 'fd7a:115c::1']) expect(isPrivatePeer(a), a).toBe(true);
    for (const a of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2001:db8::1', '::ffff:1.2.3.4', '', undefined]) expect(isPrivatePeer(a), String(a)).toBe(false);
  });

  it('and only under a name a home network uses', () => {
    for (const h of ['192.168.1.20:8787', 'homebox:8787', 'homebox.local', 'localhost:8787', '[::1]:8787']) expect(isPrivateHostHeader(h), h).toBe(true);
    // a public name that was pointed at this computer is a web page trying to reach in
    for (const h of ['evil.example.com', 'evil.example.com:8787', '8.8.8.8', '..local', 'a b.local', undefined]) expect(isPrivateHostHeader(h), String(h)).toBe(false);
  });

  it('V-10: under ts.net, where anyone can have a name, only this computer’s own', () => {
    const own = ['Homebox', 'desk.tail9.ts.net'];
    for (const h of ['homebox.tail1.ts.net', 'homebox.tail1.ts.net:8787', 'desk.tail9.ts.net']) expect(isPrivateHostHeader(h, own), h).toBe(true);
    for (const h of ['evil.tail1.ts.net', 'evil.homebox.ts.net', 'ts.net', 'homebox.ts.net.evil.com']) expect(isPrivateHostHeader(h, own), h).toBe(false);
    expect(isPrivateHostHeader(`${hostname().toLowerCase()}.tail1.ts.net`)).toBe(true);
  });
});

describe('the origin the API is told', () => {
  const [own, web] = ['https://192.168.1.2:8787', 'http://localhost:5173'];
  it('is the trusted one for the app, which names itself, and the real one for a web page', () => {
    expect(originFor({ origin: own }, own, web)).toBe(web);
    expect(originFor({ origin: 'https://evil.example.com' }, own, web)).toBe('https://evil.example.com');
    expect(originFor({ origin: 'http://192.168.1.2:8787' }, own, web)).toBe('http://192.168.1.2:8787');
  });
  it('V-10: is not made up for whoever says nothing', () => {
    for (const headers of [{}, { 'sec-fetch-site': 'none' }, { 'sec-fetch-site': 'same-origin' }, { 'sec-fetch-site': 'cross-site' }]) expect(originFor(headers, own, web)).toBeUndefined();
  });
});

describe('where a path goes', () => {
  it('to the API, the sync service or the phone page', () => {
    expect(routeFor('/api/auth/get-session')).toEqual({ kind: 'api', url: '/api/auth/get-session' });
    expect(routeFor('/sync/upload')).toEqual({ kind: 'api', url: '/sync/upload' });
    expect(routeFor('/powersync/sync/stream?x=1')).toEqual({ kind: 'sync', url: '/sync/stream?x=1' });
    expect(routeFor('/powersync/write-checkpoint2.json?client_id=x')).toEqual({ kind: 'sync', url: '/write-checkpoint2.json?client_id=x' });
    expect(routeFor('/phone').kind).toBe('page');
    expect(routeFor('/').kind).toBe('home');
    expect(routeFor('/powersyncer').kind).toBe('none');
    expect(routeFor('/admin').kind).toBe('none');
  });

  it('never to signing up', () => {
    expect(routeFor('/api/auth/sign-up/email').kind).toBe('refused');
    expect(routeFor('/api/auth/sign-up?x').kind).toBe('refused');
    expect(routeFor('/api/auth/sign-in/email').kind).toBe('api');
  });

  it.each([
    '/api/auth//sign-up/email',
    '/api/auth/./sign-up/email',
    '/api/auth/sign%2Dup/email',
    '/api/auth/../api/auth/sign-up/email',
    '/api/auth/SIGN-UP/email',
    '/api/auth/sign%2dUP/email',
    '/api/auth/%73ign-up/email',
    '/api/auth%2Fsign-up/email',
    '/api/auth/%2e/sign-up/email',
    '/api/auth/sign%252Dup/email',
    '/api\\auth\\sign-up/email',
    '/api/auth/x/../sign-up/email',
    '/api/auth/x/..',
    'http://localhost:3001/api/auth/sign-up/email',
    '//evil/api/auth/sign-up/email',
    '/api/auth/%E0%A4%A',
  ])('V-10: nor by another spelling: %s', (url) => {
    expect(['refused', 'none']).toContain(routeFor(url).kind);
  });

  it('nor to what the sync service has for its operator', () => {
    for (const path of ['', '/', '/api/admin/v1/execute-sql', '/api/admin/v1/diagnostics', '/api/sync-rules/v1/deploy', '/probes/liveness', '/sync/stream/x', '/sync']) expect(routeFor(`/powersync${path}`).kind, path).toBe('none');
  });

  it('and leaves an ordinary path as it was sent', () => {
    expect(routeFor('/api/auth/reset-password/a%20b?x=%2F..%2F')).toEqual({ kind: 'api', url: '/api/auth/reset-password/a%20b?x=%2F..%2F' });
  });
});

describe('the address on the page', () => {
  it('is the Wi-Fi one, not a virtual machine', () => {
    const v4 = (address: string) => [{ family: 'IPv4', internal: false, address }];
    expect(lanAddresses({ 'vEthernet (WSL)': v4('172.28.0.1'), Ethernet: v4('192.168.1.9'), 'Wi-Fi': v4('192.168.1.20'), Loopback: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }] })).toEqual(['192.168.1.20', '192.168.1.9', '172.28.0.1']);
    expect(lanAddresses({ WAN: v4('8.8.4.4') })).toEqual([]);
  });
});

type Answer = { status: number; headers: IncomingMessage['headers']; text: string; key: string };

describe('the certificate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prisms-key-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('is made from the computer’s own key, and the same every time', () => {
    const path = join(dir, 'identity.pem');
    const [one, two] = [loadIdentity(path), loadIdentity(path)];
    const cert = new X509Certificate(one.tls.cert);
    expect(cert.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')).toBe(one.id);
    expect(cert.verify(cert.publicKey)).toBe(true);
    expect(cert.ca).toBe(false);
    expect(Date.parse(cert.validFrom)).toBeLessThan(Date.now());
    expect(namesOf(one.tls.cert)).toEqual(['prisms.local']);
    expect(two.id).toBe(one.id);
    expect(loadIdentity(join(dir, 'another.pem')).id).not.toBe(one.id);
  });

  it('is never written over a key that cannot be read just now', () => {
    const path = join(dir, 'broken.pem');
    writeFileSync(path, 'half a key');
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(loadIdentity(path).id).toBeTruthy();
    expect(readFileSync(path, 'utf8')).toBe('half a key');
    expect(said).toHaveBeenCalledOnce();
    said.mockRestore();
  });

  it('goes by a code both sides work out alike', async () => {
    for (let i = 0; i < 40; i += 1) {
      const { id } = loadIdentity(join(dir, `${i}.pem`));
      expect(codeOnComputer(id)).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){2}$/);
      expect(await computerCode(id)).toBe(codeOnComputer(id));
    }
  });
});

describe('the gateway at work', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prisms-gateway-'));
  const identity = loadIdentity(join(dir, 'keys', 'identity.pem'));
  const seen: IncomingMessage[] = [];
  let api: Server, sync: Server, gateway: Server, plain: string, port: number;
  const listen = async (s: Server) => {
    s.listen(0, '127.0.0.1');
    await once(s, 'listening');
    return (s.address() as AddressInfo).port;
  };
  const keyOf = (cert: PeerCertificate) => new X509Certificate(cert.raw).publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
  /** Whom the app trusts: only the computer it was paired with, known by its key and not by a name. */
  const trust = (who = identity) => ({
    ca: who.tls.cert as string,
    checkServerIdentity: (_name: string, cert: PeerCertificate) => (keyOf(cert) === who.id ? undefined : new Error('not the computer it was paired with')),
  });
  /** One request over TLS, the way the app makes it, to a computer it was paired with (`by`). */
  const ask = (path: string, { method = 'GET', headers = {}, body, at = port, servername, by = identity }: { method?: string; headers?: Record<string, string>; body?: string; at?: number; servername?: string; by?: typeof identity } = {}) =>
    new Promise<Answer>((done, fail) => {
      const req = https.request({ host: '127.0.0.1', port: at, path, method, headers, ...trust(by), agent: false, ...(servername && { servername }) }, (res) => {
        const key = keyOf((res.socket as TLSSocket).getPeerCertificate());
        let text = '';
        res.setEncoding('utf8').on('data', (d) => (text += d));
        res.on('end', () => done({ status: res.statusCode!, headers: res.headers, text, key }));
      });
      req.on('error', fail).end(body);
    });

  beforeAll(async () => {
    api = http.createServer((req, res) => {
      seen.push(req);
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': ['a=1; HttpOnly', 'b=2; Secure'] });
        res.end(JSON.stringify({ path: req.url, body }));
      });
    });
    sync = http.createServer((req, res) => {
      seen.push(req);
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      res.write('{"line":1}\n');
      setTimeout(() => res.end('{"line":2}\n'), 40);
    });
    sync.on('upgrade', (req: IncomingMessage, socket: Socket) => {
      seen.push(req);
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
      socket.on('data', (d) => socket.write(`echo:${d.toString()}`));
      socket.on('error', () => undefined);
    });
    writeFileSync(join(dir, 'prisms.apk'), 'an app');
    gateway = createGateway({ apiUrl: `http://127.0.0.1:${await listen(api)}`, syncUrl: `http://127.0.0.1:${await listen(sync)}`, webOrigin: 'http://localhost:5173', apkPath: join(dir, 'prisms.apk'), identity, name: 'Homebox' });
    port = await listen(gateway);
    plain = `http://127.0.0.1:${port}`;
  });
  afterAll(() => {
    for (const s of [gateway, api, sync]) {
      s.closeAllConnections();
      s.close();
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it('says who it is, over a connection made with its key', async () => {
    const said = await ask('/phone/hello');
    expect(JSON.parse(said.text)).toEqual({ app: 'prisms', name: 'Homebox', id: identity.id });
    expect(said.key).toBe(identity.id);
    // without one, only that it is there: a name and a key anyone could repeat
    expect(await (await fetch(`${plain}/phone/hello`)).json()).toEqual({ app: 'prisms' });
  });

  it('V-10: gives nothing private to anyone who asks over plain http', async () => {
    const before = seen.length;
    for (const [path, init] of [
      ['/api/auth/sign-in/email', { method: 'POST', body: '{"email":"a@b.c","password":"x"}' }],
      ['/api/auth/get-session', {}],
      ['/api/powersync/token', {}],
      ['/sync/export', {}],
      ['/powersync/sync/stream', {}],
    ] as [string, RequestInit][]) {
      const res = await fetch(`${plain}${path}`, init);
      expect(res.status, path).toBe(426);
      expect((await res.json()) as object).toMatchObject({ error: 'E_TLS' });
    }
    const socket = connect(port, '127.0.0.1');
    socket.write('GET /powersync/sync/stream HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    await once(socket, 'close');
    expect(seen).toHaveLength(before);
  });

  it('V-09: a relay in between can pass the connection on, and can read none of it', async () => {
    const caught: Buffer[] = [];
    // someone on the network who says "that's me" and hands every byte to the real computer
    const relay = createServer((from) => {
      const to = connect(port, '127.0.0.1');
      from.on('data', (d) => caught.push(d)).pipe(to).on('data', (d) => caught.push(d)).pipe(from);
      for (const s of [from, to]) s.on('error', () => undefined);
    });
    relay.listen(0, '127.0.0.1');
    await once(relay, 'listening');
    const answer = await ask('/api/auth/sign-in/email', { at: (relay.address() as AddressInfo).port, method: 'POST', body: '{"password":"hunter2-hunter2"}', headers: { cookie: 'session=very-secret' } });
    expect(answer.key).toBe(identity.id);
    expect(answer.text).toContain('hunter2');
    const all = Buffer.concat(caught).toString('latin1');
    expect(all.length).toBeGreaterThan(500);
    for (const secret of ['hunter2', 'very-secret', 'sign-in']) expect(all).not.toContain(secret);
    relay.close();
  });

  it('V-09: a stranger with a certificate of their own is turned away', async () => {
    const theirs = loadIdentity(join(dir, 'stranger.pem'));
    const stranger = createGateway({ identity: theirs, name: 'Homebox' }) as Server;
    const at = await listen(stranger);
    // they can repeat the computer's name and its key, but not make a connection with it
    await expect(ask('/phone/hello', { at })).rejects.toThrow(/self-signed certificate|not the computer/);
    expect((await ask('/phone/hello', { at, by: theirs })).key).toBe(theirs.id);
    expect(theirs.id).not.toBe(identity.id);
    stranger.closeAllConnections();
    stranger.close();
  });

  it('uses a certificate of the user’s own for the name it is for, and nobody else’s', async () => {
    const other = loadIdentity(join(dir, 'tail.pem'));
    // selfSigned() names every certificate prisms.local, which will do for a name here
    const named = createGateway({ identity, tls: { cert: other.tls.cert, key: other.tls.key } }) as Server;
    const at = await listen(named);
    expect((await ask('/phone/hello', { at, servername: 'prisms.local', by: other })).key).toBe(other.id);
    expect((await ask('/phone/hello', { at })).key).toBe(identity.id);
    named.closeAllConnections();
    named.close();
    expect(typeof selfSigned).toBe('function');
  });

  it('speaks nothing older than TLS 1.2', async () => {
    const old = tlsConnect({ host: '127.0.0.1', port, ...trust(), maxVersion: 'TLSv1.1', minVersion: 'TLSv1', ciphers: 'DEFAULT@SECLEVEL=0' });
    await expect(once(old, 'secureConnect')).rejects.toThrow(/protocol version/);
  });

  it('gives each phone the page it can use', async () => {
    const android = 'Mozilla/5.0 (Linux; Android 16; SM-S931B) AppleWebKit/537.36';
    const iPhone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15';
    expect([android, iPhone, 'Mozilla/5.0 (Windows NT 10.0)', undefined].map(phoneOf)).toEqual(['android', 'iphone', null, null]);
    const pageOn = async (agent: string) => (await fetch(`${plain}/phone`, { headers: { 'user-agent': agent } })).text();
    // an iPhone can do nothing with an Android app
    expect(await pageOn(iPhone)).not.toContain('prisms.apk');
    expect(await pageOn(iPhone)).toContain('prisms://connect?server=https%3A%2F%2F');
    expect(await pageOn(android)).toContain('prisms.apk');
    expect(await pageOn('Mozilla/5.0 (Windows NT 10.0)')).not.toContain('prisms://');
    // an iPad says it is a Mac, so a Mac is offered it as well
    if (lanAddresses().length > 0) expect(await pageOn('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Version/18.0 Safari/605.1.15')).toContain('On an iPad');
  });

  it('shows the code and the app’s checksum on the computer’s own screen', async () => {
    const page = await (await fetch(`${plain}/phone`, { headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0)' } })).text();
    if (lanAddresses().length > 0) {
      expect(page).toContain(codeOnComputer(identity.id));
      expect(page).toContain(createHash('sha256').update('an app').digest('hex'));
    }
    // a phone is told to look there: its copy of the page comes over the air, code and all
    const onPhone = await (await fetch(`${plain}/phone`, { headers: { 'user-agent': 'Android' } })).text();
    expect(onPhone).not.toContain(codeOnComputer(identity.id));
    expect(onPhone).toContain("Homebox's own screen");
  });

  it('answers a phone that calls out on the network', async () => {
    const ear = answerCalls(0, 8787);
    await once(ear, 'listening');
    const phone = createSocket('udp4');
    phone.bind(0, '127.0.0.1');
    await once(phone, 'listening');
    phone.send('something else', ear.address().port, '127.0.0.1');
    phone.send('prisms?', ear.address().port, '127.0.0.1');
    const [answer] = (await once(phone, 'message')) as [Buffer];
    expect(JSON.parse(answer.toString())).toEqual({ app: 'prisms', port: 8787 });
    phone.close();
    ear.close();
  });

  it('passes a request on whole, with its real sender', async () => {
    const res = await ask('/api/x?y=1', { method: 'POST', body: '{"n":1}', headers: { 'x-real-ip': '1.2.3.4', 'x-forwarded-for': '1.2.3.4', 'x-forwarded-host': 'evil', origin: `https://127.0.0.1:${port}`, cookie: 'a=1' } });
    expect(JSON.parse(res.text)).toEqual({ path: '/api/x?y=1', body: '{"n":1}' });
    // the API behind speaks http and leaves "Secure" out
    expect(res.headers['set-cookie']).toEqual(['a=1; HttpOnly; Secure', 'b=2; Secure']);
    const { headers } = seen.at(-1)!;
    expect(headers['x-real-ip']).toBe('127.0.0.1');
    expect(headers['x-forwarded-for']).toBe('127.0.0.1');
    expect(headers['x-forwarded-proto']).toBe('https');
    expect(headers['x-forwarded-host']).toBeUndefined();
    expect(headers['origin']).toBe('http://localhost:5173');
    expect(headers['cookie']).toBe('a=1');
    await ask('/api/x');
    expect(seen.at(-1)!.headers['origin']).toBeUndefined();
  });

  it('is not brought down by an odd request, or by someone who only knocks', async () => {
    // Node's own client won't send it; a stranger on the network does as they like
    const said = async (lines: string) => {
      const socket = tlsConnect({ host: '127.0.0.1', port, ...trust() });
      await once(socket, 'secureConnect');
      socket.write(`${lines}\r\nHost: 127.0.0.1\r\nTrailer: X\r\nConnection: close\r\n\r\n`);
      const [bytes] = (await once(socket, 'data')) as [Buffer];
      socket.destroy();
      return bytes.toString().split('\r\n')[0];
    };
    expect(await said('GET /api/x HTTP/1.1')).toBe('HTTP/1.1 200 OK');
    expect(await said('GET /powersync/sync/stream HTTP/1.1')).toBe('HTTP/1.1 200 OK');
    for (const bytes of ['', '\x16', '\x16\x03\x01garbage', 'garbage\r\n\r\n']) {
      const socket = connect(port, '127.0.0.1');
      socket.on('error', () => undefined);
      await once(socket, 'connect');
      socket.end(bytes);
      await once(socket.resume(), 'close');
    }
    expect((await ask('/phone/hello')).status).toBe(200);
    expect((await fetch(`${plain}/phone/hello`)).status).toBe(200);
  });

  it('refuses to open accounts', async () => {
    const before = seen.length;
    expect((await ask('/api/auth/sign-up/email', { method: 'POST', body: '{}' })).status).toBe(403);
    expect((await ask('/api/auth/sign%2Dup/email', { method: 'POST', body: '{}' })).status).toBe(403);
    expect((await ask('/api/auth//sign-up/email', { method: 'POST', body: '{}' })).status).toBe(404);
    expect(seen).toHaveLength(before);
  });

  it('answers nobody who came under a public name', async () => {
    expect((await ask('/phone/hello', { headers: { host: 'evil.example.com' } })).status).toBe(403);
    const status = await new Promise((done) => http.get({ host: '127.0.0.1', port, path: '/phone/hello', headers: { host: 'evil.example.com' } }, (r) => (r.resume(), done(r.statusCode))));
    expect(status).toBe(403);
  });

  it('streams the sync line by line', async () => {
    const lines: string[] = [];
    await new Promise<void>((done, fail) => {
      https
        .get({ host: '127.0.0.1', port, path: '/powersync/sync/stream', ...trust(), agent: false }, (res) => {
          res.setEncoding('utf8').on('data', (d: string) => lines.push(d));
          res.on('end', done);
        })
        .on('error', fail);
    });
    expect(lines).toEqual(['{"line":1}\n', '{"line":2}\n']);
    expect(seen.at(-1)!.url).toBe('/sync/stream');
  });

  it('carries a WebSocket', async () => {
    const socket = tlsConnect({ host: '127.0.0.1', port, ...trust() });
    await once(socket, 'secureConnect');
    socket.write(`GET /powersync/sync/stream HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: x\r\n\r\n`);
    const [hello] = (await once(socket, 'data')) as [Buffer];
    expect(hello.toString()).toMatch(/^HTTP\/1\.1 101/);
    expect(seen.at(-1)!.url).toBe('/sync/stream');
    expect(seen.at(-1)!.headers['x-real-ip']).toBe('127.0.0.1');
    socket.write('ping');
    const [echo] = (await once(socket, 'data')) as [Buffer];
    expect(echo.toString()).toBe('echo:ping');
    socket.destroy();
  });

  it('hands out the app', async () => {
    const res = await fetch(`${plain}/phone/prisms.apk`);
    expect(res.headers.get('content-type')).toBe('application/vnd.android.package-archive');
    expect(await res.text()).toBe('an app');
  });

  it('says so when the platform is not running', async () => {
    const alone = createGateway({ apiUrl: 'http://127.0.0.1:1', syncUrl: 'http://127.0.0.1:1', apkPath: join(dir, 'none.apk'), identity }) as Server;
    const at = await listen(alone);
    expect((await ask('/api/x', { at })).status).toBe(502);
    expect((await fetch(`http://127.0.0.1:${at}/phone/prisms.apk`)).status).toBe(404);
    alone.closeAllConnections();
    alone.close();
  });

  it('keeps its key as a public one: what it shows is all a phone needs', () => {
    // and the same one for good, from the file
    expect(loadIdentity(join(dir, 'keys', 'identity.pem')).id).toBe(identity.id);
    expect(createPublicKey({ key: Buffer.from(identity.id, 'base64'), format: 'der', type: 'spki' }).asymmetricKeyType).toBe('ec');
  });
});
