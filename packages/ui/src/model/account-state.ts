/**
 * What one account leaves on a device besides its database, and getting rid of it (V-17).
 *
 * Folded projects, the journal's filter with the names in it, which days are locked, a
 * break and the tasks it interrupted: all of it sits in localStorage, and some in memory
 * for as long as the page lives. The next person to sign in on a shared computer used to
 * get it. So one place drops it all, on signing out and when the account changes.
 *
 * How the device itself is set (clock format, the sidebar, snapping) stays: that belongs
 * to whoever uses the device. The rule for telling the two apart is that rows have ids:
 * a preference that names one, in its key or in what it holds, is about an account's data.
 * What gives nothing away like that is named below.
 */

/** Of an account, though no id says so. */
const NAMED = new Set([
  'prisms.journal.filter', // tag, project and vision, by name
  'prisms.journal.locked', // dates that have a locked note
  'prisms.hlc_floor', // how far an import moved this account's clock on
  'prisms.myday.pins',
  'prisms.myday.stop',
  'prisms.phone.problems',
  'prisms.weather', // the forecast of the places they go to
]);
/** Of the device, though they look like it: who it is, and whose state this is. (The remembered user is session-boot's.) */
const KEPT = new Set(['prisms.device_id', 'prisms.user', 'prisms.account']);
const OWNER_KEY = 'prisms.account';
const ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>;

function storage(): Store | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null; // blocked: then nothing was kept there either
  }
}

const resets = new Set<() => void>();
/** For a module that keeps some of this in memory: how to forget it. */
export function onAccountCleared(reset: () => void): void {
  resets.add(reset);
}

/** Drop everything of the account that just left, here and in memory. The database is not this one's to clear. */
export function clearAccountClientState(userId: string, s: Store | null = storage()): void {
  if (s) {
    const keys: string[] = [];
    for (let i = 0; i < s.length; i += 1) {
      const key = s.key(i);
      if (key !== null) keys.push(key);
    }
    for (const key of keys) {
      if (!key.startsWith('prisms.') || KEPT.has(key)) continue;
      if (NAMED.has(key) || key.includes(userId) || ID.test(key) || ID.test(s.getItem(key) ?? '')) s.removeItem(key);
    }
    s.removeItem(OWNER_KEY);
  }
  for (const reset of resets) reset();
}

/**
 * `userId` is the one signed in on this device from now on. When what is kept here is
 * somebody else's, it goes first: a session that ran out, or a page that was closed in the
 * middle, never got as far as signing out.
 */
export function claimAccountClientState(userId: string, s: Store | null = storage()): void {
  const owner = s?.getItem(OWNER_KEY) ?? null;
  if (owner === userId) return;
  if (owner !== null) clearAccountClientState(owner, s);
  try {
    s?.setItem(OWNER_KEY, userId);
  } catch {
    /* full or blocked: the next sign-out clears it all the same */
  }
}
