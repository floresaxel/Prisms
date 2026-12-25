/**
 * The address of the Prisms server the app talks to (pure; unit-tested).
 *
 * One address is all there is to set: the API, the uploads and the sync stream
 * all hang off it (`/api`, `/sync`, `/powersync`), on the phone gateway as on a
 * real deployment (infra/nginx/web.conf).
 *
 * Plain http is only accepted for addresses that stay on a private network: a
 * computer at home, or one reached through a VPN such as Tailscale. Anything
 * else must be https, or passwords would cross the internet readable.
 */

/** The port the computer's phone gateway listens on (scripts/phone-gateway.mjs). */
export const GATEWAY_PORT = 8787;

export type AddressResult = { ok: true; origin: string } | { ok: false; reason: string };

/** Hosts that cannot be reached from the public internet. */
export function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home') || h.endsWith('.ts.net')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  // a bare computer name ("my-pc") only resolves on the local network
  if (!m) return /^[a-z0-9-]+$/.test(h);
  const [a, b, c, d] = m.slice(1).map(Number) as [number, number, number, number];
  if ([a, b, c, d].some((n) => n > 255)) return false;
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

const URL_PARTS = /^(?:(https?):\/\/)?([^/:?#\s]+)(?::(\d{1,5}))?(?:[/?#].*)?$/i;

/** What was typed, as an origin: the scheme and port filled in when left out. */
export function parseAddress(input: string): AddressResult {
  const text = input.trim();
  if (text === '') return { ok: false, reason: 'Type the address shown on your computer.' };
  const m = URL_PARTS.exec(text);
  if (!m) return { ok: false, reason: "That doesn't look like an address. It should look like 192.168.1.20." };
  const [, scheme, rawHost, port] = m;
  const host = rawHost!.toLowerCase();
  if (/^[\d.]+$/.test(host) && !/^(\d{1,3}\.){3}\d{1,3}$/.test(host)) {
    return { ok: false, reason: 'That address is missing a part. It should look like 192.168.1.20.' };
  }
  if (port !== undefined && (Number(port) < 1 || Number(port) > 65535)) return { ok: false, reason: 'That port number is not a real one.' };
  const isPrivate = isPrivateHost(host);
  const protocol = scheme?.toLowerCase() ?? (isPrivate ? 'http' : 'https');
  if (protocol === 'http' && !isPrivate) {
    return { ok: false, reason: 'A server on the internet needs an https address, so your password stays private.' };
  }
  // a home address typed bare means the gateway's port, not port 80
  const withPort = port ?? (scheme === undefined && isPrivate ? String(GATEWAY_PORT) : undefined);
  const isDefault = withPort === undefined || (protocol === 'https' && withPort === '443') || (protocol === 'http' && withPort === '80');
  return { ok: true, origin: `${protocol}://${host}${isDefault ? '' : `:${withPort}`}` };
}

/** The address as shown to a person: no scheme, and no port when it is the usual one. */
export function displayAddress(origin: string): string {
  return origin.replace(/^http:\/\//, '').replace(new RegExp(`:${GATEWAY_PORT}$`), '');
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
