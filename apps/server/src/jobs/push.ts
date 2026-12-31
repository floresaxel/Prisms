/**
 * Push adapters behind one interface (§11 notify.dispatch, §12.3). Web Push
 * (browser/desktop) and Expo (mobile) implement the same `PushAdapter` so the
 * dispatch job is transport-agnostic; tests use a recording mock adapter.
 */
import { lookup } from 'node:dns/promises';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

import { Expo } from 'expo-server-sdk';
import webpush from 'web-push';

export interface PushNotification {
  title: string;
  body: string;
  data?: Record<string, unknown>;
}

export interface PushTarget {
  kind: 'web' | 'expo';
  endpoint: string;
  keys?: { p256dh?: string; auth?: string } | null;
}

export interface PushSendResult {
  ok: boolean;
  error?: string;
}

export interface PushAdapter {
  readonly kind: 'web' | 'expo';
  send(target: PushTarget, notification: PushNotification): Promise<PushSendResult>;
}

export interface PushAdapters {
  web?: PushAdapter;
  expo?: PushAdapter;
}

export interface VapidConfig {
  subject: string;
  publicKey: string;
  privateKey: string;
}

/**
 * SEC-6/F12, V-15: is this Web Push endpoint safe for the server to POST to?
 *
 * `webpush.sendNotification` issues a server-side request to whatever URL the
 * subscription row carries. The value originates on the client, so an
 * attacker-chosen endpoint would turn the job queue into an SSRF probe — and this
 * server sits on a Tailscale network alongside private hosts, with Postgres and
 * PowerSync on localhost.
 *
 * Push endpoints are the browser vendors', and there are four of them. So the hosts are
 * listed, instead of the addresses that are not allowed being guessed at. What the name
 * then resolves to is checked too, when the connection is made (publicOnlyAgent).
 *
 * NOTE: no route currently writes `push_subscriptions`, so this is a LATENT
 * vector, not a live one. It is guarded now because the wearables work adds the
 * registration path, and a guard added after the route is a guard added late.
 */
const PUSH_HOSTS = ['fcm.googleapis.com', 'web.push.apple.com'];
const PUSH_DOMAINS = ['.push.services.mozilla.com', '.notify.windows.com', '.push.apple.com'];

export function isAllowedWebPushEndpoint(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.port !== '' || url.username !== '' || url.password !== '') return false;
  const host = url.hostname.toLowerCase();
  return PUSH_HOSTS.includes(host) || PUSH_DOMAINS.some((domain) => host.endsWith(domain) && host.length > domain.length);
}

const NOT_PUBLIC_V4 = new BlockList();
for (const [net, bits] of [
  ['0.0.0.0', 8], // this host
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // CGNAT — Tailscale's range
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local (cloud metadata)
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 3], // multicast, reserved, broadcast
] as const) {
  NOT_PUBLIC_V4.addSubnet(net, bits, 'ipv4');
}
const GLOBAL_V6 = new BlockList();
GLOBAL_V6.addSubnet('2000::', 3, 'ipv6');
/** Parts of 2000::/3 that lead elsewhere: tunnels that carry an IPv4 address of their own, and documentation. */
const NOT_PUBLIC_V6 = new BlockList();
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]] as const) NOT_PUBLIC_V6.addSubnet(net, bits, 'ipv6');

/** V-15: is this IP address one on the public internet? (What is not an address at all is not.) */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !NOT_PUBLIC_V4.check(address, 'ipv4');
  if (family !== 6) return false;
  // Everything outside 2000::/3 is out: ::, ::1, fc00::/7, fe80::/10, and IPv4 in IPv6
  // clothes (::ffff:127.0.0.1, 64:ff9b::/96).
  return GLOBAL_V6.check(address, 'ipv6') && !NOT_PUBLIC_V6.check(address, 'ipv6');
}

type Resolve = (host: string) => Promise<{ address: string; family: number }[]>;

/**
 * V-15: a name anyone could point at 127.0.0.1. The agent resolves the host itself, refuses
 * it if ANY of its addresses is not public, and connects to one of those it has just
 * checked, so a second lookup cannot come back with another answer. (web-push follows no
 * redirects.)
 */
export function publicOnlyAgent(resolve: Resolve = (host) => lookup(host, { all: true })): https.Agent {
  const checked: LookupFunction = (host, options, callback) => {
    resolve(host).then(
      (found) => {
        if (found.length === 0 || !found.every((a) => isPublicAddress(a.address))) {
          callback(new Error(`push endpoint ${host} does not resolve to a public address (V-15)`), '', 0);
        } else if (options.all) {
          callback(null, found);
        } else {
          callback(null, found[0]!.address, found[0]!.family);
        }
      },
      (error: NodeJS.ErrnoException) => callback(error, '', 0),
    );
  };
  return new https.Agent({ lookup: checked });
}

export class WebPushAdapter implements PushAdapter {
  readonly kind = 'web' as const;
  private readonly agent = publicOnlyAgent();
  constructor(vapid: VapidConfig) {
    webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  }
  async send(target: PushTarget, notification: PushNotification): Promise<PushSendResult> {
    if (!isAllowedWebPushEndpoint(target.endpoint)) {
      return { ok: false, error: 'endpoint rejected: not a browser vendor push endpoint (SEC-6/F12)' };
    }
    try {
      await webpush.sendNotification(
        { endpoint: target.endpoint, keys: { p256dh: target.keys?.p256dh ?? '', auth: target.keys?.auth ?? '' } },
        JSON.stringify({ title: notification.title, body: notification.body, data: notification.data ?? {} }),
        { agent: this.agent },
      );
      return { ok: true };
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  }
}

export class ExpoPushAdapter implements PushAdapter {
  readonly kind = 'expo' as const;
  private readonly expo = new Expo();
  async send(target: PushTarget, notification: PushNotification): Promise<PushSendResult> {
    if (!Expo.isExpoPushToken(target.endpoint)) return { ok: false, error: 'invalid expo push token' };
    try {
      const [ticket] = await this.expo.sendPushNotificationsAsync([
        { to: target.endpoint, title: notification.title, body: notification.body, data: notification.data ?? {} },
      ]);
      return ticket && ticket.status === 'ok' ? { ok: true } : { ok: false, error: ticket?.status ?? 'no ticket' };
    } catch (error) {
      return { ok: false, error: String(error) };
    }
  }
}

/** Build the real adapters from env (VAPID for web; Expo needs no server key). Missing config ⇒ that channel is unavailable. */
export function createPushAdapters(env: NodeJS.ProcessEnv = process.env): PushAdapters {
  const adapters: PushAdapters = { expo: new ExpoPushAdapter() };
  if (env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY) {
    adapters.web = new WebPushAdapter({
      subject: env.VAPID_SUBJECT ?? 'mailto:admin@prisms.local',
      publicKey: env.VAPID_PUBLIC_KEY,
      privateKey: env.VAPID_PRIVATE_KEY,
    });
  }
  return adapters;
}
