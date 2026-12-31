/**
 * Local development: what is easier for whoever builds Prisms on this computer, and that
 * nobody else gets any of it (src/local-dev.ts). No database needed.
 */
import http from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { networkInterfaces } from 'node:os';

import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';

import { createAuthThrottle } from '../src/auth-throttle';
import { csrfGuard } from '../src/csrf';
import { DEV_AUTH_SECRET, DEV_POWERSYNC_SECRET, loadConfig } from '../src/env';
import { listen, type Listening } from '../src/listen';
import { isLoopbackUrl, isThisComputer, scriptNeedsOrigin } from '../src/local-dev';

const REAL = { BETTER_AUTH_SECRET: 'x'.repeat(48), POWERSYNC_JWT_SECRET: 'y'.repeat(48) };
const LAN = '192.168.1.66';

describe('who is in local development', () => {
  it('a server on the published secrets, on this computer', () => {
    expect(loadConfig({ BETTER_AUTH_SECRET: DEV_AUTH_SECRET, POWERSYNC_JWT_SECRET: DEV_POWERSYNC_SECRET })).toMatchObject({
      localDev: true,
      hosts: ['127.0.0.1', '::1'],
      rateLimit: { limit: 5_000 },
      authRateLimit: { limit: 10, exemptThisComputer: true },
    });
  });

  it.each([
    ['secrets of its own', { ...REAL }],
    ['secrets of its own at a public address', { ...REAL, BETTER_AUTH_URL: 'https://prisms.example.com' }],
    ['a smoke test of the real thing', { NODE_ENV: 'production', PRISMS_ALLOW_DEV_SECRETS: '1', BETTER_AUTH_SECRET: DEV_AUTH_SECRET, POWERSYNC_JWT_SECRET: DEV_POWERSYNC_SECRET }],
  ])('not one with %s: it has the real limits', (_, env) => {
    expect(loadConfig(env)).toMatchObject({ localDev: false, hosts: null, rateLimit: { limit: 120 }, authRateLimit: { limit: 10, exemptThisComputer: false } });
  });

  it('and one people can reach does not even start on them, so there is no way into it from outside', () => {
    expect(() => loadConfig({ BETTER_AUTH_SECRET: DEV_AUTH_SECRET, POWERSYNC_JWT_SECRET: DEV_POWERSYNC_SECRET, BETTER_AUTH_URL: 'http://192.168.1.2:3001' })).toThrow(/loopback/);
  });

  it('a setting wins, so the limits themselves can be tried out', () => {
    const dev = { BETTER_AUTH_SECRET: DEV_AUTH_SECRET, POWERSYNC_JWT_SECRET: DEV_POWERSYNC_SECRET };
    expect(loadConfig({ ...dev, AUTH_RATE_LIMIT: '10', COMMAND_RATE_LIMIT: '7' })).toMatchObject({ rateLimit: { limit: 7 }, authRateLimit: { limit: 10, exemptThisComputer: false } });
    expect(loadConfig({ ...dev, HOST: '0.0.0.0' }).hosts).toBeNull();
    expect(loadConfig({ ...REAL, HOST: '10.0.0.5, 127.0.0.1' }).hosts).toEqual(['10.0.0.5', '127.0.0.1']);
  });
});

describe('a call that began on this computer', () => {
  const from = (peer: string | null, headers: Record<string, string> = {}) => isThisComputer(peer, (name) => headers[name]);
  it('is one from here that names nobody else', () => {
    for (const peer of ['127.0.0.1', '::1', '::ffff:127.0.0.1']) expect(from(peer), peer).toBe(true);
    // the dev server, for a page opened here
    expect(from('127.0.0.1', { 'x-forwarded-for': '::1' })).toBe(true);
  });
  it.each([
    ['another machine', LAN, {}],
    ['nobody knows whom', null, {}],
    ['another machine that says it is this one', LAN, { 'x-real-ip': '127.0.0.1', 'x-forwarded-for': '127.0.0.1' }],
    ['a phone, by way of the gateway', '127.0.0.1', { 'x-real-ip': LAN, 'x-forwarded-for': LAN }],
    ['another machine, by way of a dev server open to the network', '::1', { 'x-forwarded-for': LAN }],
    ['the same, claiming to be local first', '::1', { 'x-forwarded-for': `127.0.0.1, ${LAN}` }],
    ['a proxy of another kind', '127.0.0.1', { forwarded: `for=${LAN}` }],
    ['a proxy that only says it is one', '127.0.0.1', { via: '1.1 tunnel' }],
    ['an address left empty', '127.0.0.1', { 'x-real-ip': '' }],
  ])('not one from %s', (_, peer, headers) => expect(from(peer, headers)).toBe(false));
});

describe('the sign-in limit', () => {
  const app = (exempt: boolean, peer: string) => {
    const a = new Hono();
    a.use('/api/auth/*', createAuthThrottle({ limit: 3, windowMs: 60_000, trustProxy: 'loopback', exemptThisComputer: exempt, peerAddress: () => peer }));
    a.post('/api/auth/*', (c) => c.text('in'));
    return a;
  };
  const tries = async (a: Hono, n: number, headers: Record<string, string> = {}) => {
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push((await a.request('/api/auth/sign-in/email', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: `{"email":"a@b.c","n":${i}}` })).status);
    return out;
  };

  it('does not hold up a test suite here', async () => {
    expect(new Set(await tries(app(true, '127.0.0.1'), 200))).toEqual(new Set([200]));
  });
  it('holds for a phone, for the network, and for anyone who only says they are local', async () => {
    expect(await tries(app(true, '127.0.0.1'), 4, { 'x-real-ip': LAN, 'x-forwarded-for': LAN })).toEqual([200, 200, 200, 429]);
    expect(await tries(app(true, LAN), 4)).toEqual([200, 200, 200, 429]);
    expect(await tries(app(true, LAN), 4, { 'x-real-ip': '127.0.0.1' })).toEqual([200, 200, 200, 429]);
  });
  it('holds for everyone anywhere else', async () => {
    expect(await tries(app(false, '127.0.0.1'), 4)).toEqual([200, 200, 200, 429]);
  });
});

describe('a script without an Origin', () => {
  const needs = (peer: string, headers: Record<string, string> = {}) => scriptNeedsOrigin(peer, (name) => headers[name]);
  it('is helped here, and only when it can be no page', () => {
    expect(needs('127.0.0.1')).toBe(true);
    expect(needs('::1', { 'sec-fetch-mode': 'cors' })).toBe(true); // Node's own fetch says this much
    expect(needs('127.0.0.1', { origin: 'https://evil.example' })).toBe(false);
    expect(needs('127.0.0.1', { origin: 'null' })).toBe(false); // a page that hides
    for (const site of ['cross-site', 'same-site', 'same-origin', 'none']) expect(needs('127.0.0.1', { 'sec-fetch-site': site }), site).toBe(false);
    expect(needs(LAN)).toBe(false);
    expect(needs('127.0.0.1', { 'x-real-ip': LAN })).toBe(false);
  });
});

describe('pages on this computer', () => {
  it('are told apart by where they are, not by what their address looks like', () => {
    for (const url of ['http://localhost:5173', 'http://127.0.0.1:41234', 'http://[::1]:8080', 'https://localhost']) expect(isLoopbackUrl(url), url).toBe(true);
    for (const url of ['http://localhost.evil.example', 'http://evil.example/localhost', 'http://localhost@evil.example', 'http://127.0.0.1.evil.example', 'null', '', 'http://0.0.0.0:3001', `http://${LAN}:5173`]) expect(isLoopbackUrl(url), url).toBe(false);
  });
});

describe('the cross-site check', () => {
  const app = new Hono();
  app.use('*', csrfGuard((o) => o === 'https://prisms.example.com'));
  app.all('*', (c) => c.text('in'));
  const ask = async (method: string, headers: Record<string, string> = {}) => (await app.request('/x', { method, headers })).status;

  it('lets the app change, and take away, what is its own', async () => {
    const origin = 'https://prisms.example.com';
    expect(await ask('POST', { origin, 'content-type': 'application/json' })).toBe(200);
    expect(await ask('DELETE', { origin })).toBe(200); // it has no body to say anything about
    expect(await ask('GET')).toBe(200);
  });
  it('and no other page, whatever it uses', async () => {
    for (const method of ['GET', 'POST', 'DELETE', 'PUT', 'PATCH']) expect(await ask(method, { origin: 'https://evil.example', 'content-type': 'application/json' }), method).toBe(403);
    expect(await ask('POST', { 'sec-fetch-site': 'cross-site', 'content-type': 'application/json' })).toBe(403);
    // what a form can send without asking first
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x']) expect(await ask('POST', { 'content-type': type }), type).toBe(415);
    expect(await ask('POST')).toBe(415);
  });
});

describe('where it listens', () => {
  const open: Listening[] = [];
  afterEach(async () => {
    for (const l of open.splice(0)) await l.close();
  });
  const start = async (hosts: string[] | null, port = 0) => {
    const l = await listen(() => new Response('ok'), port, hosts);
    open.push(l);
    return l;
  };
  const answers = (host: string, port: number) =>
    new Promise<boolean>((done) => {
      http.get({ host, port, timeout: 1500 }, (res) => (res.resume(), done(true))).on('error', () => done(false)).on('timeout', function (this: http.ClientRequest) { this.destroy(); });
    });
  const lan = Object.values(networkInterfaces()).flat().find((i) => i && i.family === 'IPv4' && !i.internal)?.address;

  it('on both names of this computer, and not on the network', async () => {
    const { port } = await start(['127.0.0.1', '::1']);
    expect(await answers('127.0.0.1', port)).toBe(true);
    expect(await answers('localhost', port)).toBe(true);
    if (lan) expect(await answers(lan, port), lan).toBe(false);
  });

  it('everywhere when it is a real server', async () => {
    const { port } = await start(null);
    expect(await answers('127.0.0.1', port)).toBe(true);
    if (lan) expect(await answers(lan, port), lan).toBe(true);
  });

  it('says so when the port is taken, and leaves nothing half open', async () => {
    const other = createServer().listen(0, '127.0.0.1');
    await new Promise((done) => other.once('listening', done));
    const { port } = other.address() as AddressInfo;
    await expect(listen(() => new Response('ok'), port, ['127.0.0.1', '::1'])).rejects.toMatchObject({ code: 'EADDRINUSE' });
    expect(await answers('::1', port)).toBe(false);
    other.close();
  });
});
