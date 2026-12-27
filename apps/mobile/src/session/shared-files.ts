/**
 * Files made for another app to take (a backup, the journal as text). They live in
 * a folder of their own, so that all of them can go: a minute after they were
 * handed over, before the next one is made, when the app opens, and at sign-out.
 */
import { Directory, File, Paths } from 'expo-file-system/next';

const FOLDER = 'shared';

export function sharedFile(name: string): File {
  const folder = new Directory(Paths.cache, FOLDER);
  if (!folder.exists) folder.create();
  return new File(folder, name);
}

export function clearShared(): void {
  try {
    const folder = new Directory(Paths.cache, FOLDER);
    if (folder.exists) folder.delete();
  } catch {
    /* the phone clears this folder by itself when it needs the room */
  }
}