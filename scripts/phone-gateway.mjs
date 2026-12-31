/**
 * The phone gateway: one address on this computer that the phone app uses for
 * everything (sign-in, uploads and the sync stream), and a page that puts the
 * app on a phone.
 *
 *   node scripts/phone-gateway.mjs            then open http://localhost:8787/phone
 *
 * Why it exists: the dev stack is spread over three ports that only this
 * computer can use as they are (auth trusts http://localhost:5173 alone, and
 * PowerSync listens on loopback). This gives a phone the single origin a real
 * deployment has (infra/nginx/web.conf), with the same two rules:
 *
 *   /api/, /sync/   → the API server
 *   /powersync/     → PowerSync, prefix stripped, streams and WebSockets included (what the apps use of it)
 *
 * What it will and won't do:
 *   - it answers private-network addresses only (home Wi-Fi, a VPN such as
 *     Tailscale), whatever the firewall lets through;
 *   - what is private goes over TLS only, under a certificate made from this computer's
 *     own key, which is what the app knows it by (phone-tls.mjs). The same port still
 *     answers plain http with the page that puts the app on a phone, which a phone
 *     without the app has to be able to open, and with nothing else;
 *   - accounts are not made through it: that stays on the computer;
 *   - it states who is calling (X-Real-IP) itself, so sign-in attempts are
 *     limited per device and a caller cannot pretend to be another;
 *   - it vouches for the app's own requests (Origin), never for a web page's.
 *
 * Environment: PRISMS_PHONE_PORT (8787), PRISMS_API_URL (http://localhost:3001),
 * PRISMS_SYNC_URL (http://localhost:8081), PRISMS_WEB_ORIGIN (http://localhost:5173),
 * PRISMS_APK (the file /phone offers; default ~/.prisms/phone/prisms.apk).
 * PRISMS_PHONE_TLS_CERT and PRISMS_PHONE_TLS_KEY: a certificate of your own for a name
 * (`tailscale cert my-pc.tail1234.ts.net` makes one), used for whoever asks for that name.
 *
 * A computer's address changes with the network it is on. Phones find it again by
 * calling out on the network (Android: UDP, same port; iPhones: Bonjour, see
 * phone-mdns.mjs), and know it by a key it made for itself once
 * (~/.prisms/phone/identity.pem): only then does a phone's sign-in go to the new
 * address.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { createReadStream, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { connect, createServer } from 'node:net';
import { homedir, hostname, networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { createSecureContext } from 'node:tls';
import { fileURLToPath } from 'node:url';

import { advertise } from './phone-mdns.mjs';
import { qrMatrix, qrPath } from '../packages/ui/src/model/qr.ts';
import { computerCode, namesOf, selfSigned } from './phone-tls.mjs';

// ── the rules (pure; tested in apps/mobile/test/gateway.test.ts) ─────────────

const bareIp = (address) => (address ?? '').replace(/^::ffff:/i, '').replace(/%.*$/, '').toLowerCase();

/** Only machines on a private network get an answer. */
export function isPrivatePeer(address) {
  const ip = bareIp(address);
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
  if (m) {
    const [a, b] = [Number(m[1]), Number(m[2])];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
  }
  // loopback, link-local, and the private (ULA) range, which Tailscale's IPv6 is in
  return ip === '::1' || /^fe[89ab]/.test(ip) || /^f[cd]/.test(ip);
}

/**
 * A name a home network uses. A public name pointing here is a web page trying to reach in.
 * Anyone can have a name under ts.net, so of those only this computer's own counts: the one
 * Tailscale gives it, after what it is called, and any in a certificate it was given.
 */
export function isPrivateHostHeader(host, own = [hostname()]) {
  const name = (host ?? '').toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  if (isPrivatePeer(name)) return true;
  if (own.some((n) => n.toLowerCase() === name)) return true;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net$/.test(name)) return own.some((n) => n.toLowerCase().split('.')[0] === name.split('.')[0]);
  return /^[a-z0-9-]+$/.test(name) || /^[a-z0-9-]+(\.[a-z0-9-]+)*\.(local|lan|home|localhost)$/.test(name);
}

/**
 * The Origin the API is told. The app is not a web page: it names the address it talks to
 * itself, and that becomes the one origin the API trusts. Anything else a request says is
 * passed on as it is (the API then turns foreign sites away), and a request that says
 * nothing is not vouched for.
 */
export const originFor = (headers, own, trusted) => (headers.origin === own ? trusted : headers.origin);

/**
 * What the apps ask the sync service. It has doors for its operator as well (its rules, its
 * tables, SQL), shut unless someone sets a key for them; no phone needs to get as far.
 */
const SYNC_PATHS = new Set(['/powersync/sync/stream', '/powersync/write-checkpoint.json', '/powersync/write-checkpoint2.json']);

/**
 * Which server a path belongs to, and the path it has there.
 *
 * What is decided here has to be about the same path the server behind then reads (V-10).
 * So a path that can be read two ways (dots, doubled slashes, slashes and percent signs
 * written as %2f and %25) goes nowhere: the app sends none.
 */
export function routeFor(url) {
  const raw = url.split(/[?#]/)[0];
  if (!raw.startsWith('/') || /%(2e|2f|5c|25|0)|\\|\/\/|\/\.{1,2}(\/|$)/i.test(raw)) return { kind: 'none' };
  let path;
  try {
    path = decodeURIComponent(raw);
  } catch {
    return { kind: 'none' };
  }
  if (/^\/api\/auth\/sign-?up/i.test(path)) return { kind: 'refused' };
  if (path.startsWith('/api/') || path.startsWith('/sync/')) return { kind: 'api', url };
  if (SYNC_PATHS.has(path)) return { kind: 'sync', url: url.slice('/powersync'.length) };
  if (path === '/phone/hello') return { kind: 'hello' };
  if (path === '/phone/prisms.apk') return { kind: 'apk' };
  if (path === '/phone' || path === '/phone/') return { kind: 'page' };
  if (path === '/') return { kind: 'home' };
  return { kind: 'none' };
}

/** This computer's addresses, the one a phone on the same Wi-Fi can use first. */
export function lanAddresses(interfaces = networkInterfaces()) {
  const score = ({ name, address }) => {
    let s = /wi-?fi|wlan|wireless/i.test(name) ? 0 : /^(ethernet|eth|en)/i.test(name) ? 1 : 3;
    // adapters of virtual machines and containers: real addresses no phone can reach
    if (/vethernet|wsl|docker|hyper-v|virtualbox|vmware|loopback/i.test(name)) s += 10;
    if (address.startsWith('169.254.')) s += 20;
    return s;
  };
  return Object.entries(interfaces)
    .flatMap(([name, list]) => (list ?? []).filter((i) => i.family === 'IPv4' && !i.internal).map((i) => ({ name, address: i.address })))
    .filter((i) => isPrivatePeer(i.address))
    .sort((a, b) => score(a) - score(b))
    .map((i) => i.address);
}

// ── who this computer is ─────────────────────────────────────────────────────

/** This computer's own key, made the first time it is needed. Without a place to keep it, one for this run. */
export function loadIdentity(path) {
  let key;
  try {
    key = createPrivateKey(readFileSync(path));
  } catch {
    key = generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey;
    try {
      mkdirSync(dirname(path), { recursive: true });
      // never over one that is there and could not be read just now: every phone goes by it
      writeFileSync(path, key.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
    } catch (e) {
      console.error(`Using a key for this run only (${e.message}). Phones that are paired won't take this for the same computer until the one in ${path} can be read.`);
    }
  }
  return {
    /** What phones know it by. */
    id: createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64'),
    /** What it shows for itself on every connection: only the holder of the key can finish the handshake. */
    tls: { key: key.export({ type: 'pkcs8', format: 'pem' }), cert: selfSigned(key) },
  };
}

/** What a phone shouts, and a computer with Prisms answers to. */
const CALL = 'prisms?';

/** Answer phones that call out on the network. Nothing depends on it: a phone can also ask every address in turn. */
export function answerCalls(port, httpPort = port) {
  const socket = createSocket('udp4');
  socket.on('message', (message, from) => {
    if (from.port === 0 || message.toString() !== CALL || !isPrivatePeer(from.address)) return;
    // with a callback, an answer that can't be sent is only that, and not an error that closes the socket
    socket.send(JSON.stringify({ app: 'prisms', port: httpPort }), from.port, from.address, () => undefined);
  });
  socket.on('error', () => socket.close());
  socket.bind(port, '0.0.0.0');
  return socket;
}

// ── the page ─────────────────────────────────────────────────────────────────

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** Which phone a page is opened on, if any: only an Android one can take the app straight from here. (An iPad says it is a Mac.) */
export function phoneOf(userAgent) {
  if (/android/i.test(userAgent ?? '')) return 'android';
  return /iphone|ipad|ipod/i.test(userAgent ?? '') ? 'iphone' : null;
}

/** With four light modules all round: a scanner needs the border. */
function qr(text) {
  const rows = qrMatrix(text);
  if (rows === null) return '';
  return `<svg viewBox="-4 -4 ${rows.length + 8} ${rows.length + 8}" shape-rendering="crispEdges" role="img" aria-label="QR code"><path fill="#0e1726" d="${qrPath(rows)}"/></svg>`;
}

/**
 * `code` is for this computer's own screen only. This page travels unprotected, so on a
 * phone it could be somebody else's, code and all: there it says where to look instead.
 */
function page({ address, port, name, apk, phone, mayBeIpad, code }) {
  const origin = `http://${address ?? 'localhost'}:${port}`;
  const connect = `prisms://connect?server=${encodeURIComponent(`https://${address ?? 'localhost'}:${port}`)}`;
  const size = apk ? `${Math.round(apk.size / 1e6)} MB` : '';
  const openHere = `<li><a class="btn${phone === 'iphone' ? '' : ' plain'}" href="${connect}">Open it here</a><small>The app shows a code. Say yes if it is the one on ${esc(name)}'s own screen (this page there: localhost:${port}/phone), then sign in as you do on it.</small></li>`;
  let body;
  if (phone === 'iphone') {
    body = `<h1>Prisms on this iPhone</h1>
<ol>
${openHere}
</ol>
<p class="dim">If nothing opens, the app is not on this iPhone yet. Apple lets no web page install one, so it is put on from a computer: <b>apps/mobile/README.md</b> says how.</p>`;
  } else if (phone === 'android') {
    body = `<h1>Prisms on this phone</h1>
<ol>
<li>${apk ? `<a class="btn" href="/phone/prisms.apk">Download the app</a><small>${size}. When it is done, open the file. Android asks once whether your browser may install apps: allow it.</small>` : 'The app has not been built on this computer yet.'}</li>
${openHere}
</ol>`;
  } else if (address) {
    body = `<h1>Prisms on your phone</h1>
<div class="qr">${qr(`${origin}/phone`)}</div>
<p>Join the same Wi-Fi as this computer and point the phone's camera here,<br>or open <b>${esc(address)}:${port}/phone</b> in its browser.</p>
<p class="dim">Already have the app? The address it asks for is <b>${esc(address)}</b>.</p>
${code ? `<p class="code"><small>Before you sign in, the phone shows this computer's code. Only say yes if it is</small><b>${code}</b></p>` : ''}
${code && apk ? `<p class="dim sum">The app, ${size}. SHA-256 <span>${apk.sha256}</span></p>` : ''}
${apk ? '' : '<p class="warn">The app has not been built on this computer yet.</p>'}
${mayBeIpad ? `<p class="dim">On an iPad with the app? <a href="${connect}">Open it here</a>.</p>` : ''}`;
  } else {
    body = '<h1>Prisms on your phone</h1><p>This computer is not on a network a phone can join. Connect it to your Wi-Fi, then reload.</p>';
  }
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Prisms on your phone</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-content:center;justify-items:center;text-align:center;padding:32px 24px;box-sizing:border-box;background:#f4f5f7;color:#0e1726;font:17px/1.55 Inter,system-ui,sans-serif}
svg.mark{width:72px;height:72px}h1{font:500 30px/1.25 "Space Grotesk",Inter,system-ui,sans-serif;margin:14px 0 18px}
.qr{background:#fff;border-radius:24px;padding:22px;box-shadow:0 8px 26px rgba(16,24,40,.12)}.qr svg{display:block;width:232px;height:232px}
p{margin:18px 0 0;max-width:460px}.dim{color:#5b6678}.warn{color:#8a4b05}ol{list-style:none;margin:0;padding:0;display:grid;gap:26px;width:min(340px,86vw)}
.btn{display:block;background:#2459e6;color:#fff;text-decoration:none;font-weight:600;border-radius:99px;padding:15px 20px}.plain{background:#e9ebf0;color:#0e1726}
small{display:block;color:#5b6678;margin-top:9px;font-size:14px}
.code b{display:block;margin-top:6px;font:600 27px/1.2 ui-monospace,Consolas,monospace;letter-spacing:.04em}
.sum{font-size:12px}.sum span{font-family:ui-monospace,Consolas,monospace;word-break:break-all}
</style>
<svg class="mark" viewBox="6 0 188 188" fill="none" stroke-linejoin="round" stroke-width="7"><g stroke="#0e1726"><path d="M100 18 179.9 76 149.4 170H50.6L20.1 76Z"/><path d="M100 57.5 159.1 100.4 136.6 170H63.4L40.9 100.4Z"/></g><path d="M100 124.4 124 141.8 114.8 170H85.2L76 141.8Z" fill="#2f6bff" stroke="#2f6bff"/></svg>
${body}</html>`;
}

// ── the server ───────────────────────────────────────────────────────────────

export function createGateway({
  port = 8787,
  apiUrl = 'http://localhost:3001',
  syncUrl = 'http://localhost:8081',
  webOrigin = 'http://localhost:5173',
  apkPath = join(homedir(), '.prisms', 'phone', 'prisms.apk'),
  identityPath = join(homedir(), '.prisms', 'phone', 'identity.pem'),
  /** Who this computer is, for a caller that has loaded it already. */
  identity = loadIdentity(identityPath),
  name = hostname(),
  /** A certificate of the user's own ({ cert, key } as PEM), for the names it is for. */
  tls = null,
} = {}) {
  const targets = { api: new URL(apiUrl), sync: new URL(syncUrl) };
  const code = computerCode(identity.id);
  const ownNames = [hostname(), ...(tls ? namesOf(tls.cert) : [])];

  /** The caller's headers as the server behind should see them. */
  const forwarded = (req, target) => {
    const headers = { ...req.headers, host: target.host };
    const peer = bareIp(req.socket.remoteAddress);
    headers['x-real-ip'] = peer;
    headers['x-forwarded-for'] = peer;
    headers['x-forwarded-proto'] = 'https';
    delete headers['x-forwarded-host'];
    // trailers are not passed on, and announcing them on a request that isn't sent in chunks makes Node throw
    delete headers.trailer;
    const origin = originFor(req.headers, `https://${req.headers.host}`, webOrigin);
    if (origin === undefined) delete headers.origin;
    else headers.origin = origin;
    return headers;
  };

  const text = (res, status, body, type = 'text/plain; charset=utf-8') => {
    res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
    res.end(body);
  };

  const proxy = (req, res, target, url) => {
    const out = http.request({ protocol: target.protocol, hostname: target.hostname, port: target.port, method: req.method, path: url, headers: forwarded(req, target) }, (answer) => {
      // the API behind speaks http, and leaves this out; a phone should never send them over anything but this
      const cookies = answer.headers['set-cookie']?.map((c) => (/;\s*secure\b/i.test(c) ? c : `${c}; Secure`));
      res.writeHead(answer.statusCode ?? 502, { ...answer.headers, ...(cookies && { 'set-cookie': cookies }) });
      // the sync stream trickles: send its headers now, not with its first line
      res.flushHeaders();
      answer.pipe(res);
      answer.on('error', () => res.destroy());
    });
    out.on('error', () => {
      if (res.headersSent) res.destroy();
      else text(res, 502, JSON.stringify({ error: 'Prisms is not running on this computer.' }), 'application/json');
    });
    // the phone went away: let go of the stream behind it too
    res.on('close', () => out.destroy());
    req.pipe(out);
  };

  const apkFile = () => stat(apkPath).then((s) => (s.isFile() ? s : null), () => null);
  /** The app file with its checksum, worked out once for each build of it. */
  const summed = { of: '', sha256: '' };
  const apkSummed = async () => {
    const file = await apkFile();
    if (!file) return null;
    const of = `${file.mtimeMs}/${file.size}`;
    if (summed.of !== of) {
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(apkPath)) hash.update(chunk);
      Object.assign(summed, { of, sha256: hash.digest('hex') });
    }
    return { size: file.size, sha256: summed.sha256 };
  };

  const answer = (secure) => async (req, res) => {
    if (!isPrivatePeer(req.socket.remoteAddress) || !isPrivateHostHeader(req.headers.host, ownNames)) {
      text(res, 403, 'Prisms only answers on your own network.');
      return;
    }
    const route = routeFor(req.url ?? '/');
    if (!secure && (route.kind === 'api' || route.kind === 'sync')) {
      // V-10: passwords, sessions and everything written down. An app from before this asks here.
      text(res, 426, JSON.stringify({ error: 'E_TLS', message: "Update Prisms on this phone: your computer's phone page has the new one." }), 'application/json');
      return;
    }
    switch (route.kind) {
      case 'api':
      case 'sync':
        proxy(req, res, targets[route.kind], route.url);
        return;
      case 'refused':
        text(res, 403, JSON.stringify({ message: 'Create your account on the computer first.' }), 'application/json');
        return;
      case 'hello':
        // over plain http anyone could say this; what counts is the key the connection was made with
        text(res, 200, JSON.stringify({ app: 'prisms', ...(secure && { name, id: identity.id }) }), 'application/json');
        return;
      case 'apk': {
        const file = await apkFile();
        if (!file) {
          text(res, 404, 'The app has not been built on this computer yet.');
          return;
        }
        res.writeHead(200, {
          'content-type': 'application/vnd.android.package-archive',
          'content-disposition': 'attachment; filename="Prisms.apk"',
          'content-length': file.size,
          'cache-control': 'no-store',
        });
        if (req.method === 'HEAD') res.end();
        else createReadStream(apkPath).on('error', () => res.destroy()).pipe(res);
        return;
      }
      case 'page': {
        const here = /^(127\.|::1$)/.test(bareIp(req.socket.remoteAddress));
        const apk = await (here ? apkSummed() : apkFile()).catch(() => null);
        text(res, 200, page({ address: lanAddresses()[0], port, name, apk, phone: phoneOf(req.headers['user-agent']), mayBeIpad: /macintosh/i.test(req.headers['user-agent'] ?? ''), code: here ? code : null }), 'text/html; charset=utf-8');
        return;
      }
      case 'home':
        res.writeHead(302, { location: '/phone' });
        res.end();
        return;
      default:
        text(res, 404, 'Not found');
    }
  };

  const plain = http.createServer(answer(false));
  const secure = https.createServer(
    {
      ...identity.tls,
      minVersion: 'TLSv1.2',
      // under a name the user has a certificate for, that one
      SNICallback: (asked, done) => done(null, own && namesOf(tls.cert).includes(asked.toLowerCase()) ? own : undefined),
    },
    answer(true),
  );
  const own = tls ? createSecureContext({ ...tls, minVersion: 'TLSv1.2' }) : null;

  // WebSockets: hand the raw connection over once the request line is rewritten
  plain.on('upgrade', (_req, socket) => socket.destroy());
  secure.on('upgrade', (req, socket, head) => {
    const route = routeFor(req.url ?? '/');
    if (route.kind !== 'sync' || !isPrivatePeer(req.socket.remoteAddress) || !isPrivateHostHeader(req.headers.host, ownNames)) {
      socket.destroy();
      return;
    }
    const target = targets.sync;
    const behind = connect(Number(target.port || 80), target.hostname, () => {
      const lines = Object.entries(forwarded(req, target)).flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map((one) => `${k}: ${one}`));
      behind.write(`${req.method} ${route.url} HTTP/1.1\r\n${lines.join('\r\n')}\r\n\r\n`);
      if (head.length > 0) behind.write(head);
      behind.pipe(socket).pipe(behind);
    });
    // small, frequent messages: don't wait to fill a packet
    behind.setNoDelay(true);
    socket.setNoDelay(true);
    const end = () => {
      behind.destroy();
      socket.destroy();
    };
    for (const s of [behind, socket]) s.on('error', end).on('close', end);
  });

  // a sync stream stays open for as long as the app does
  for (const s of [plain, secure]) {
    s.requestTimeout = 0;
    s.timeout = 0;
  }

  // One port for both, so there is one address to type and one hole in the firewall: the
  // first byte of a TLS connection is 22, and no http request starts with that.
  const waiting = new Set();
  const server = createServer({ noDelay: true }, (socket) => {
    waiting.add(socket);
    const give = setTimeout(() => socket.destroy(), 10_000);
    const done = () => {
      clearTimeout(give);
      waiting.delete(socket);
    };
    socket.once('close', done);
    socket.on('error', () => socket.destroy());
    socket.once('readable', () => {
      const first = socket.read(1);
      if (first === null) return; // closed without a word: somebody looking whether the door is open
      done();
      socket.unshift(first);
      (first[0] === 0x16 ? secure : plain).emit('connection', socket);
    });
  });
  return Object.assign(server, {
    computerId: identity.id,
    closeAllConnections: () => {
      for (const socket of waiting) socket.destroy();
      plain.closeAllConnections();
      secure.closeAllConnections();
    },
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { env } = process;
  const port = Number(env.PRISMS_PHONE_PORT) || 8787;
  const { PRISMS_PHONE_TLS_CERT: cert, PRISMS_PHONE_TLS_KEY: key } = env;
  if (Boolean(cert) !== Boolean(key)) {
    console.error('PRISMS_PHONE_TLS_CERT and PRISMS_PHONE_TLS_KEY go together: set both, or neither.');
    process.exit(1);
  }
  const server = createGateway({
    tls: cert ? { cert: readFileSync(cert, 'utf8'), key: readFileSync(key, 'utf8') } : null,
    port,
    apiUrl: env.PRISMS_API_URL || undefined,
    syncUrl: env.PRISMS_SYNC_URL || undefined,
    webOrigin: env.PRISMS_WEB_ORIGIN || undefined,
    apkPath: env.PRISMS_APK || undefined,
  });
  server.on('error', (e) => {
    console.error(e.code === 'EADDRINUSE' ? `Port ${port} is already in use: the phone gateway may be running already.` : e.message);
    process.exit(1);
  });
  server.listen(port, '0.0.0.0', () => {
    answerCalls(port);
    advertise({
      // two gateways of one computer (a test starts a second one) are two different services
      name: port === 8787 ? hostname() : `${hostname()} ${port}`,
      host: `prisms-${createHash('sha256').update(server.computerId).digest('hex').slice(0, 12)}-${port}`,
      port,
      isPrivate: isPrivatePeer,
    });
    const [address] = lanAddresses();
    console.log(`Phone gateway on :${port}${address ? `. On the phone, open http://${address}:${port}/phone` : ' (no network a phone can reach)'}`);
  });
}
