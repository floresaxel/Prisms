/** PowerSync web SDK setup (wa-sqlite/OPFS, §12.3) — two-layer store (M8). */
import { PowerSyncDatabase, SyncStreamConnectionMethod } from '@powersync/web';
import {
  clearReadCaches,
  CLIENT_TABLE_NAMES,
  clientSchema,
  createConnector,
  getDeviceId,
  readWholeTables,
  startCommandUpload,
  watchTablesFromSql,
  type CommandRejection,
  type WatchableDb,
} from '@prisms/ui';

import { config } from './config';

export function createDb(userId: string): PowerSyncDatabase {
  // clientSchema = the synced replica PLUS the local-only overlay tables
  // (client_commands / overlay_effects / sync_review_items) the two-layer store needs.
  // §13.2/S9-F1: the OPFS filename is PER ACCOUNT, so signing in as a different
  // user on a shared device never opens the previous account's replica/queue.
  const db = new PowerSyncDatabase({ schema: clientSchema, database: { dbFilename: `prisms-${userId}.db` } });
  // Each watch names its table in its SQL; reading it there saves the two lookup
  // round-trips PowerSync otherwise makes per watch before the query can run.
  // …and a whole table is read from the rows as they are stored, so each is parsed once
  // and the ones that did not change stay the same objects.
  return readWholeTables(watchTablesFromSql(db, CLIENT_TABLE_NAMES), clientSchema);
}

/**
 * ONE open database per account for the page's lifetime.
 *
 * The boot opens the remembered account's database before React has rendered
 * anything (`early-open.ts`), and the app must pick up that same instance
 * rather than open the file a second time — as must React's StrictMode, whose
 * double render used to construct two databases for one account in dev.
 */
const openDbs = new Map<string, PowerSyncDatabase>();

export function dbFor(userId: string): PowerSyncDatabase {
  let db = openDbs.get(userId);
  if (!db) {
    db = createDb(userId);
    openDbs.set(userId, db);
  }
  return db;
}

/**
 * Let the next `dbFor` for this account build a fresh instance: after sign-out
 * (whose `disconnectAndClear` already ran on this one).
 */
export function forgetDb(userId: string): void {
  openDbs.delete(userId);
}

/**
 * The boot opened the remembered account's database, and someone else is signed in
 * (V-17): it is closed, and emptied when everything in it has reached the server. What
 * has not is kept for the account it belongs to, in a file only that account opens;
 * throwing it away would lose work that nobody was asked about.
 */
export async function dropDb(userId: string): Promise<void> {
  const db = openDbs.get(userId);
  openDbs.delete(userId);
  if (!db) return;
  try {
    const [row] = await db.getAll<{ n: number }>("SELECT count(*) AS n FROM client_commands WHERE status = 'pending'");
    if ((row?.n ?? 0) === 0) await db.disconnectAndClear();
  } catch (e) {
    console.error('could not clear the last account’s data', e);
  }
  await db.close().catch(() => undefined);
}

export async function connectDb(db: PowerSyncDatabase, onReject: (r: CommandRejection[]) => void): Promise<() => void> {
  const deviceId = getDeviceId();
  const connector = createConnector({ apiBaseUrl: config.apiBaseUrl, powersyncUrl: config.powersyncUrl, deviceId });
  // said outright: PowerSync 2 streams over HTTP unless told, and the proxy (infra/nginx/web.conf)
  // is set up for the WebSocket this app has always used
  await db.connect(connector, { connectionMethod: SyncStreamConnectionMethod.WEB_SOCKET });
  // Uploads are the named command envelopes read from client_commands (not the
  // CRUD queue, which local-only writes never fill). Drive them from the pending
  // queue; on rejection the overlay has already rolled back, so just surface it.
  return startCommandUpload(db as unknown as WatchableDb, { apiBaseUrl: config.apiBaseUrl, deviceId, onReject });
}

/**
 * §13.2/S9-F1 sign-out: end this account's LOCAL presence on this device. If
 * unsynced commands would be lost, `confirm(pending)` gates the wipe — return
 * false to keep them and abort the sign-out. On proceed, `disconnectAndClear()`
 * drops the synced replica AND the local command queue, and `clearReadCaches()`
 * empties the in-memory SWR read cache, so nothing of this account survives for
 * the next login on a shared device (the cross-account replica/queue exposure
 * S9-F1 describes). Returns true if it cleared, false if the user cancelled.
 */
export async function clearLocalAccount(
  db: { getAll<T>(sql: string): Promise<T[]>; disconnectAndClear(): Promise<void> },
  confirm: (pending: number) => boolean,
): Promise<boolean> {
  const pending =
    (await db.getAll<{ n: number }>("SELECT count(*) AS n FROM client_commands WHERE status = 'pending'"))[0]?.n ?? 0;
  if (pending > 0 && !confirm(pending)) return false;
  await db.disconnectAndClear();
  clearReadCaches();
  return true;
}
