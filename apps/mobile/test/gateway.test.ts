import { createPublicKey, verify } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http, { type IncomingMessage, type Server } from 'node:http';
import { connect, type AddressInfo, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

// @ts-expect-error a plain script, no types
import { answerCalls, createGateway, isPrivateHostHeader, isPrivatePeer, lanAddresses, loadIdentity, originFor, phoneOf, routeFor } from '../../../scripts/phone-gateway.mjs';

describe('who gets an answer', () => {
  it('only machines on a private network', () => {
    for (const a of ['127.0.0.1', '::1', '::ffff:192.168.20.20', '192.168.1.4', '10.1.2.3', '172.20.0.1', '100.100.1.1', 'fe80::1%12', 'fd7a:115c::1']) expect(isPrivatePeer(a), a).toBe(true);
    for (const a of ['8.8.8.8', '172.32.0.1', '100.128.0.1', '2001:db8::1', '::ffff:1.2.3.4', '', undefined]) expect(isPrivatePeer(a), String(a)).toBe(false);
  });

  it('and only under a name a home network uses', () => {
    for (const h of ['192.168.1.20:8787', 'homebox:8787', 'homebox.local', 'localhost:8787', '[::1]:8787', 'pc.tail1.ts.net']) expect(isPrivateHostHeader(h), h).toBe(true);
    // a public name that was pointed at this computer is a web page trying to reach in
    for (const h of ['evil.example.com', 'evil.example.com:8787', '8.8.8.8', undefined]) expect(isPrivateHostHeader(h), String(h)).toBe(false);
  });
});

describe('the origin the API is told', () => {
  const [own, web] = ['http://192.168.1.2:8787', 'http://localhost:5173'];
  it('is the trusted one for the app, and the real one for a web page', () => {
    expect(originFor({}, own, web)).toBe(web);
    expect(originFor({ origin: own }, own, web)).toBe(web);
    expect(originFor({ origin: 'https://evil.example.com' }, own, web)).toBe('https://evil.example.com');
    expect(originFor({ 'sec-fetch-site': 'cross-site' }, own, web)).toBeUndefined();
    expect(originFor({ 'sec-fetch-site': 'same-origin' }, own, web)).toBe(web);
  });
});

describe('where a path goes', () => {
  it('to the API, the sync service or the phone page', () => {
    expect(routeFor('/api/auth/get-session')).toEqual({ kind: 'api', url: '/api/auth/get-session' });
    expect(routeFor('/sync/upload')).toEqual({ kind: 'api', url: '/sync/upload' });
    expect(routeFor('/powersync/sync/stream?x=1')).toEqual({ kind: 'sync', url: '/sync/stream?x=1' });
    expect(routeFor('/powersync')).toEqual({ kind: 'sync', url: '/' });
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
});

describe('the address on the page', () => {
  it('is the Wi-Fi one, not a virtual machine', () => {
    const v4 = (address: string) => [{ family: 'IPv4', internal: false, address }];
    expect(lanAddresses({ 'vEthernet (WSL)': v4('172.28.0.1'), Ethernet: v4('192.168.1.9'), 'Wi-Fi': v4('192.168.1.20'), Loopback: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }] })).toEqual(['192.168.1.20', '192.168.1.9', '172.28.0.1']);
    expect(lanAddresses({ WAN: v4('8.8.4.4') })).toEqual([]);
  });
});

describe('the gateway at work', () => {
  const dir = mkdtempSync(join(tmpdir(), 'prisms-gateway-'));
  const seen: IncomingMessage[] = [];
  let api: Server, sync: Server, gateway: Server, base: string, port: number;
  const listen = async (s: Server) => {
    s.listen(0, '127.0.0.1');
    await once(s, 'listening');
    return (s.address() as AddressInfo).port;
  };

  beforeAll(async () => {
    api = http.createServer((req, res) => {
      seen.push(req);
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': ['a=1; HttpOnly', 'b=2'] });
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
    gateway = createGateway({ apiUrl: `http://127.0.0.1:${await listen(api)}`, syncUrl: `http://127.0.0.1:${await listen(sync)}`, webOrigin: 'http://localhost:5173', apkPath: join(dir, 'prisms.apk'), identityPath: join(dir, 'keys', 'identity.pem'), name: 'Homebox' });
    port = await listen(gateway);
    base = `http://127.0.0.1:${port}`;
  });
  afterAll(() => {
    for (const s of [gateway, api, sync]) {
      s.closeAllConnections();
      s.close();
    }
    rmSync(dir, { recursive: true, force: true });
  });

  it('says who it is', async () => {
    expect(await (await fetch(`${base}/phone/hello`)).json()).toEqual({ app: 'prisms', name: 'Homebox', id: expect.any(String) });
    const page = await fetch(`${base}/phone`, { headers: { 'user-agent': 'Android' } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('use on Homebox');
  });

  it('gives each phone the page it can use', async () => {
    const android = 'Mozilla/5.0 (Linux; Android 16; SM-S931B) AppleWebKit/537.36';
    const iPhone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15';
    expect([android, iPhone, 'Mozilla/5.0 (Windows NT 10.0)', undefined].map(phoneOf)).toEqual(['android', 'iphone', null, null]);
    const pageOn = async (agent: string) => (await fetch(`${base}/phone`, { headers: { 'user-agent': agent } })).text();
    // an iPhone can do nothing with an Android app
    expect(await pageOn(iPhone)).not.toContain('prisms.apk');
    expect(await pageOn(iPhone)).toContain('prisms://connect?server=');
    expect(await pageOn(android)).toContain('prisms.apk');
    expect(await pageOn('Mozilla/5.0 (Windows NT 10.0)')).not.toContain('prisms://');
    // an iPad says it is a Mac, so a Mac is offered it as well
    if (lanAddresses().length > 0) expect(await pageOn('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) Version/18.0 Safari/605.1.15')).toContain('On an iPad');
  });

  it('proves it, anew for every challenge', async () => {
    const hello = async (challenge: string) => (await (await fetch(`${base}/phone/hello?challenge=${challenge}`)).json()) as { id: string; proof?: string };
    const holds = (key: string, challenge: string, proof: string) => verify('sha256', Buffer.from(`prisms-phone\n${challenge}`), createPublicKey({ key: Buffer.from(key, 'base64'), format: 'der', type: 'spki' }), Buffer.from(proof, 'base64'));
    const [one, two] = ['a'.repeat(48), 'b'.repeat(48)];
    const said = await hello(one);
    expect(holds(said.id, one, said.proof!)).toBe(true);
    expect(holds(said.id, two, said.proof!)).toBe(false);
    // a stranger can repeat the name and the key, but not the proof
    const stranger = loadIdentity(join(dir, 'stranger.pem'));
    expect(holds(said.id, one, stranger.prove(one))).toBe(false);
    // it is not a machine for signing whatever it is handed
    for (const odd of ['short', 'x'.repeat(200), encodeURIComponent('not a challenge at all\n')]) expect((await hello(odd)).proof, odd).toBeUndefined();
    // the same computer after a restart
    expect(loadIdentity(join(dir, 'keys', 'identity.pem')).id).toBe(said.id);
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
    const res = await fetch(`${base}/api/x?y=1`, { method: 'POST', body: '{"n":1}', headers: { 'x-real-ip': '1.2.3.4', 'x-forwarded-for': '1.2.3.4', 'x-forwarded-host': 'evil', cookie: 'a=1' } });
    expect(await res.json()).toEqual({ path: '/api/x?y=1', body: '{"n":1}' });
    expect(res.headers.getSetCookie()).toEqual(['a=1; HttpOnly', 'b=2']);
    const { headers } = seen.at(-1)!;
    expect(headers['x-real-ip']).toBe('127.0.0.1');
    expect(headers['x-forwarded-for']).toBe('127.0.0.1');
    expect(headers['x-forwarded-host']).toBeUndefined();
    expect(headers['origin']).toBe('http://localhost:5173');
    expect(headers['cookie']).toBe('a=1');
  });

  it('is not brought down by an odd request', async () => {
    // Node's own client won't send it; a stranger on the network does as they like
    const said = async (lines: string) => {
      const socket = connect(port, '127.0.0.1');
      await once(socket, 'connect');
      socket.write(`${lines}\r\nHost: 127.0.0.1\r\nTrailer: X\r\nConnection: close\r\n\r\n`);
      const [bytes] = (await once(socket, 'data')) as [Buffer];
      socket.destroy();
      return bytes.toString().split('\r\n')[0];
    };
    expect(await said('GET /api/x HTTP/1.1')).toBe('HTTP/1.1 200 OK');
    expect(await said('GET /powersync/x HTTP/1.1')).toBe('HTTP/1.1 200 OK');
    expect((await fetch(`${base}/phone/hello`)).status).toBe(200);
  });

  it('refuses to open accounts', async () => {
    const before = seen.length;
    expect((await fetch(`${base}/api/auth/sign-up/email`, { method: 'POST', body: '{}' })).status).toBe(403);
    expect(seen).toHaveLength(before);
  });

  it('answers nobody who came under a public name', async () => {
    const status = await new Promise((done) => http.get({ host: '127.0.0.1', port, path: '/phone/hello', headers: { host: 'evil.example.com' } }, (r) => (r.resume(), done(r.statusCode))));
    expect(status).toBe(403);
  });

  it('streams the sync line by line', async () => {
    const res = await fetch(`${base}/powersync/sync/stream`);
    const reader = res.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe('{"line":1}\n');
    const second = await reader.read();
    expect(new TextDecoder().decode(second.value)).toBe('{"line":2}\n');
    expect(seen.at(-1)!.url).toBe('/sync/stream');
  });

  it('carries a WebSocket', async () => {
    const socket = connect(port, '127.0.0.1');
    await once(socket, 'connect');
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
    const res = await fetch(`${base}/phone/prisms.apk`);
    expect(res.headers.get('content-type')).toBe('application/vnd.android.package-archive');
    expect(await res.text()).toBe('an app');
  });

  it('says so when the platform is not running', async () => {
    const alone = createGateway({ apiUrl: 'http://127.0.0.1:1', syncUrl: 'http://127.0.0.1:1', apkPath: join(dir, 'none.apk'), identityPath: join(dir, 'alone.pem') }) as Server;
    const at = `http://127.0.0.1:${await listen(alone)}`;
    expect((await fetch(`${at}/api/x`)).status).toBe(502);
    expect((await fetch(`${at}/phone/prisms.apk`)).status).toBe(404);
    alone.closeAllConnections();
    alone.close();
  });
});
