/**
 * The address of the Prisms server the app talks to (pure; unit-tested).
 *
 * One address is all there is to set: the API, the uploads and the sync stream
 * all hang off it (`/api`, `/sync`, `/powersync`), on the phone gateway as on a
 * real deployment (infra/nginx/web.conf).
 *
 * It is always https: a server on the internet under a certificate the phone
 * trusts anyway, the user's own computer under one of its own, which the phone
 * knows by its key (server.ts). Android refuses plain http for this app altogether.
 *
 * What is read here has to be what the network code then connects to (V-08). A URL
 * parser takes `evil.example\.local` for the host `evil.example`, `home.local@evil.example`
 * likewise, and `010.0.0.1` for 8.0.0.1. So nothing is interpreted: a host is made of the
 * few characters a host name has, and anything else is not an address.
 */

/** The port the computer's phone gateway listens on (scripts/phone-gateway.mjs). */
export const GATEWAY_PORT = 8787;

export type AddressResult = { ok: true; origin: string } | { ok: false; reason: string };

/** Four numbers up to 255, written the one way that means the same to everybody. */
const isIPv4 = (host: string): boolean => {
  const parts = host.split('.');
  return parts.length === 4 && parts.every((p) => /^(0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255);
};

/** A name or an IPv4 address, as RFC 1123 has them. */
export function isHost(host: string): boolean {
  if (host.length > 253) return false;
  const labels = host.toLowerCase().split('.');
  if (!labels.every((l) => /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) return false;
  // one that ends in a number is taken for an IPv4 address, however odd ("10.1", "0x7f.1")
  return /^(\d+|0x[0-9a-f]*)$/.test(labels.at(-1)!) ? isIPv4(host) : true;
}

/** Hosts that cannot be reached from the public internet. */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase();
  if (!isHost(h)) return false;
  if (!isIPv4(h)) {
    // a bare computer name ("my-pc") only resolves on the local network
    return !h.includes('.') || /\.(localhost|local|lan|home|ts\.net)$/.test(h);
  }
  const [a, b] = h.split('.').map(Number) as [number, number];
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254) ||
    // carrier-grade NAT space, which Tailscale hands its machines
    (a === 100 && b >= 64 && b <= 127)
  );
}

const URL_PARTS = /^(?:(https?):\/\/)?([a-z0-9.-]+)(?::(\d{1,5}))?(?:[/?#].*)?$/i;

/** What was typed, as an origin: the scheme and port filled in when left out. */
export function parseAddress(input: string): AddressResult {
  const text = input.trim();
  if (text === '') return { ok: false, reason: 'Type the address shown on your computer.' };
  const no = { ok: false, reason: "That doesn't look like an address. It should look like 192.168.1.20." } as const;
  // a space, a control character or a letter from another script; a sign-in ("name@"); a slash that is one only to some
  if (!/^[\x21-\x7e]+$/.test(text) || /[\\@]/.test(text)) return no;
  const m = URL_PARTS.exec(text);
  if (!m) return no;
  const [, scheme, rawHost, port] = m;
  const host = rawHost!.toLowerCase();
  if (/^[\d.]+$/.test(host) && !/^(\d{1,3}\.){3}\d{1,3}$/.test(host)) {
    return { ok: false, reason: 'That address is missing a part. It should look like 192.168.1.20.' };
  }
  if (!isHost(host)) return no;
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) return { ok: false, reason: 'That port number is not a real one.' };
  const isPrivate = isPrivateHost(host);
  const plain = scheme?.toLowerCase() === 'http';
  if (plain && !isPrivate) {
    return { ok: false, reason: 'A server on the internet needs an https address, so your password stays private.' };
  }
  // a home address typed bare means the gateway's port. So does one copied from the browser, whose phone page is plain http
  const withPort = port ?? (isPrivate && (scheme === undefined || plain) ? String(GATEWAY_PORT) : '443');
  return { ok: true, origin: `https://${host}${Number(withPort) === 443 ? '' : `:${Number(withPort)}`}` };
}

/** The two halves of an origin `parseAddress` made. */
export function hostAndPort(origin: string): { host: string; port: number } {
  const [host = '', port = '443'] = origin.replace(/^https:\/\//, '').split(':');
  return { host, port: Number(port) };
}

/** The address as shown to a person: only the parts that have to be typed to get back to it. */
export function displayAddress(origin: string): string {
  const { host } = hostAndPort(origin);
  const same = (text: string) => {
    const r = parseAddress(text);
    return r.ok && r.origin === origin;
  };
  return [host, origin.replace(/^https:\/\//, '')].find(same) ?? origin;
}

/** No network is searched further than this many addresses around the phone's own. */
const MOST_NEIGHBOURS = 1022;

/**
 * Every other address of the network `192.168.1.24/24` is on, nearest numbers
 * first. (Mesh routers often hand out a /22: four times the usual 254.)
 */
export function neighbours(network: string): string[] {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?:\/(\d{1,2}))?$/.exec(network);
  if (!m) return [];
  const own = m.slice(1, 5).reduce((n, part) => n * 256 + Number(part), 0);
  const size = 2 ** (32 - Math.min(30, Math.max(8, Number(m[5] ?? 24))));
  const first = Math.floor(own / size) * size + 1;
  const last = first + size - 3;
  const out: string[] = [];
  for (let d = 1; out.length < MOST_NEIGHBOURS && (own - d >= first || own + d <= last); d++) {
    for (const n of [own - d, own + d]) if (n >= first && n <= last) out.push([24, 16, 8, 0].map((shift) => Math.floor(n / 2 ** shift) % 256).join('.'));
  }
  return out;
}

/** `prisms://connect?server=…`, from the computer's phone page. */
export function addressFromLink(url: string): string | null {
  const m = /^prisms:\/\/connect\/?\?(?:.*&)?server=([^&#]+)/i.exec(url);
  if (!m) return null;
  try {
    const parsed = parseAddress(decodeURIComponent(m[1]!));
    return parsed.ok ? parsed.origin : null;
  } catch {
    return null;
  }
}
