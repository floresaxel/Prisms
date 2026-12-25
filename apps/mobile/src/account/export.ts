/**
 * Taking your data with you: everything as one encrypted file, or the journal as
 * a folder of Markdown. Both are asked of the server, which has all of it, and
 * handed to Android's share sheet, so where they go is up to you.
 */
import * as Sharing from 'expo-sharing';

import type { DayLogEntries, ExportManifest } from '@prisms/core';
import { buildJournalArchive, exportFilename, journalArchiveFilename, serializeExport } from '@prisms/ui';

import { fetchWithin } from '../session/server';
import { clearShared, sharedFile } from '../session/shared-files';

const WAIT_MS = 60_000;

async function ask<T>(url: string): Promise<T> {
  let res: Response;
  try {
    res = await fetchWithin(WAIT_MS, url, { credentials: 'include' });
  } catch {
    throw new Error("Can't reach your computer. The backup is made there, so it has to be on.");
  }
  if (res.status === 401 || res.status === 403) throw new Error('Sign in again first.');
  if (!res.ok) throw new Error(`Your computer could not make it (${res.status}).`);
  return (await res.json()) as T;
}

async function share(name: string, content: string | Uint8Array, mimeType: string): Promise<void> {
  clearShared();
  const file = sharedFile(name);
  file.create();
  file.write(content);
  try {
    await Sharing.shareAsync(file.uri, { mimeType, dialogTitle: name });
  } finally {
    // the app it went to has its own copy by now; a backup should not lie around here
    setTimeout(clearShared, 60_000);
  }
}

/** Always encrypted from a phone: the file leaves it through other apps. */
export async function shareBackup(origin: string, passphrase: string): Promise<void> {
  if (passphrase === '') throw new Error('A backup needs a password.');
  const manifest = await ask<ExportManifest>(`${origin}/sync/export`);
  await share(exportFilename(manifest.exported_at, true), await serializeExport(manifest, { passphrase }), 'application/json');
}

interface JournalRow {
  entry_date: string;
  content: string;
  updated_at?: string;
  day_log?: DayLogEntries | null;
}

export async function shareJournal(origin: string, timezone: string): Promise<void> {
  const { entries } = await ask<{ entries: JournalRow[] }>(`${origin}/sync/journal/export`);
  if (entries.length === 0) throw new Error('There are no notes yet.');
  await share(journalArchiveFilename(new Date().toISOString()), buildJournalArchive(entries, { timezone }), 'application/zip');
}
