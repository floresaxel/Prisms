/**
 * Working on Prisms on one's own computer, and what is easier there.
 *
 * The server is in local development when it runs on the secrets published in this
 * repository. env.ts refuses those for any address but this computer's, so a server
 * people can reach is never in it, whatever else is set or forgotten.
 *
 * What it changes, so that nobody who tests all day (a person, or an assistant running
 * suites and trying branches side by side) is held up by limits meant for strangers:
 *   - programs on this computer may sign up and in as often as they like;
 *   - changes, exports and MCP calls have much higher ceilings;
 *   - a page on any port of this computer is an allowed origin, and a script needs none;
 *   - the API answers this computer only. A phone comes in through the gateway, which
 *     speaks TLS, opens no accounts, and says who is calling.
 * What it does not change: whose data is whose, what a command may do, how a password is
 * checked, and the limits on everyone who comes from somewhere else.
 */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** True when `url` addresses this computer only. */
export function isLoopbackUrl(url: string): boolean {
  try {
    return LOOPBACK_HOSTS.has(new URL(url).hostname);
  } catch {
    return false; // unreadable: treat as reachable, i.e. refuse
  }
}

const LOOPBACK_ADDRESS = /^(::1|(::ffff:)?127\.\d+\.\d+\.\d+)$/i;
export const isLoopbackAddress = (address: string | null): boolean => address !== null && LOOPBACK_ADDRESS.test(address);

/**
 * A call that began on this computer. One that comes from here may still be for somebody
 * else: the phone gateway's is for a phone, and the dev server's for whoever opened the
 * page, if it was started for the whole network. Both say for whom, so every address they
 * name has to be this computer's as well.
 */
export function isThisComputer(peer: string | null, header: (name: string) => string | undefined): boolean {
  if (!isLoopbackAddress(peer) || header('forwarded') !== undefined || header('via') !== undefined) return false;
  return ['x-real-ip', 'x-forwarded-for'].every((name) => (header(name) ?? '127.0.0.1').split(',').every((address) => isLoopbackAddress(address.trim())));
}

/**
 * A script on this computer that signs in names no Origin, and Better Auth turns it away: it
 * takes it for a page that hides where it comes from. No page can: browsers put
 * Sec-Fetch-Site on every request. So one without either is a script, and is given
 * `origin` to go by.
 */
export function scriptNeedsOrigin(peer: string | null, header: (name: string) => string | undefined): boolean {
  return header('origin') === undefined && header('sec-fetch-site') === undefined && isThisComputer(peer, header);
}

/** Ceilings while developing. Each has a setting of its own (env.ts), which wins. */
export const LOCAL_DEV_LIMITS = {
  /** Commands of one kind per account and minute (120 otherwise). */
  commands: 5_000,
  /** Tokens, exports, imports: each per account and minute (30). */
  endpoints: 1_000,
  /** Calls per MCP connection and minute (240). */
  mcpCalls: 5_000,
} as const;
