/**
 * What the shared code expects of a browser, put in place before any of it is
 * loaded. Imported for its side effect, first thing in `index.ts`.
 *
 *  - `localStorage`, over a file in the app's own directory;
 *  - `window.addEventListener` & co. The shared preference stores listen for the
 *    `storage` event, which tells one browser TAB what another one changed. A
 *    phone app has one "tab", so there is never anything to hear.
 */
import { AppState, LogBox } from 'react-native';
import { File, Paths } from 'expo-file-system/next';

import { createPersistedStorage, type PrefsFile } from './local-storage';

// the development overlay sits on top of the dock; warnings are in the log all the same
if (__DEV__) LogBox.ignoreAllLogs();

const file = new File(Paths.document, 'prisms-prefs.json');
/** Written first, then moved over the old file, so a crash mid-write loses one change at most. */
const next = new File(Paths.document, 'prisms-prefs.next.json');

const prefs: PrefsFile = {
  read: () => (file.exists ? file.text() : next.exists ? next.text() : null),
  write: (text) => {
    if (next.exists) next.delete();
    next.create();
    next.write(text);
    if (file.exists) file.delete();
    new File(next.uri).move(file);
  },
};

const g = globalThis as unknown as Record<string, unknown>;

if (g['localStorage'] === undefined) {
  const storage = createPersistedStorage(prefs);
  g['localStorage'] = storage;
  AppState.addEventListener('change', (state) => {
    if (state !== 'active') storage.flush();
  });
}

const win = (g['window'] ?? g) as Record<string, unknown>;
if (typeof win['addEventListener'] !== 'function') {
  const nothing = () => undefined;
  win['addEventListener'] = nothing;
  win['removeEventListener'] = nothing;
}
