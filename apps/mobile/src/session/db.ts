/**
 * Local-first data layer (§12.3 mobile): a PowerSync database on the shared
 * two-layer `clientSchema` (replica + local-only overlay), connected through the
 * shared `createConnector` with `startCommandUpload` driving the named-envelope
 * upload (M8). The same sync and command path as the web — only the SQLite
 * driver differs (react-native-quick-sqlite under @powersync/react-native).
 */
import { Platform } from 'react-native';
import { PowerSyncDatabase, SyncStreamConnectionMethod } from '@powersync/react-native';
import {
  clearReadCaches,
  CLIENT_TABLE_NAMES,
  clientSchema,
  createConnector,
  readWholeTables,
  startCommandUpload,
  watchTablesFromSql,
  type CommandRejection,
  type WatchableDb,
} from '@prisms/ui';

import { getDeviceId } from '../device';
import { endpointsOf, pairedId } from './server';
import { clearShared } from './shared-files';

/** One open database per account for the life of the app. */
const open = new Map<string, PowerSyncDatabase>();

/** §13.2/S9-F1: the file is PER ACCOUNT, so another user of this phone never opens the last one's data. */
export function dbFor(userId: string): PowerSyncDatabase {
  let db = open.get(userId);
  if (!db) {
    db = new PowerSyncDatabase({ schema: clientSchema, database: { dbFilename: `prisms-${userId}.sqlite` } });
    readWholeTables(watchTablesFromSql(db, CLIENT_TABLE_NAMES), clientSchema);
    open.set(userId, db);
  }
  return db;
}

/**
 * Start syncing with `origin`; resolves with the way to stop uploading.
 * `onSignedOut` is called when the server no longer knows who this is. The stream
 * itself would go on for as long as its token lasts, with nothing sent.
 */
export async function connectDb(db: PowerSyncDatabase, origin: string, { onReject, onSignedOut }: { onReject: (r: CommandRejection[]) => void; onSignedOut: () => void }): Promise<() => void> {
  const deviceId = getDeviceId();
  const endpoints = endpointsOf(origin);
  const send: typeof fetch = async (...args) => {
    const res = await fetch(...args);
    if (res.status === 401) onSignedOut();
    return res;
  };
  await db.connect(createConnector({ ...endpoints, deviceId }), {
    retryDelayMs: 3000,
    // an iPhone's WebSockets go past the place where the computer's key is checked (Pairing.swift); its requests don't.
    // Outside local pairing, keep WebSocket so production nginx never buffers HTTP streaming.
    ...(Platform.OS === 'ios' && pairedId() !== null && { connectionMethod: SyncStreamConnectionMethod.HTTP }),
  });
  // local-only overlay writes never fire uploadData, so uploads are driven from the queue
  return startCommandUpload(db as unknown as WatchableDb, { apiBaseUrl: endpoints.apiBaseUrl, deviceId, onReject, fetch: send });
}

/** Changes made on this phone that the server has not seen yet. */
export async function pendingCount(db: PowerSyncDatabase): Promise<number> {
  const rows = await db.getAll<{ n: number }>("SELECT count(*) AS n FROM client_commands WHERE status = 'pending'");
  return rows[0]?.n ?? 0;
}

/** Sign-out: wipe this account's replica, its queue, everything read from them (S9-F1), and what was made of them to share. */
export async function wipeAccount(userId: string): Promise<void> {
  clearShared();
  const db = open.get(userId);
  if (!db) return;
  try {
    await db.disconnectAndClear();
  } finally {
    open.delete(userId);
    clearReadCaches();
  }
}
