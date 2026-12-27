/**
 * What the shared code expects of a browser, put in place before any of it is
 * loaded. Imported for its side effect, first thing in `index.ts`.
 *
 *  - `localStorage`, over a file in the app's own directory;
 *  - `window.addEventListener` & co. The shared preference stores listen for the
 *    `storage` event, which tells one browser TAB what another one changed. A
 *    phone app has one "tab", so there is never anything to hear;
 *  - on an iPhone, dates that are right in every time zone (`zones.ts` says why).
 */
import { AppState, LogBox, Platform } from 'react-native';
import { File, Paths } from 'expo-file-system/next';

import { zoneOffset } from '../../modules/prisms-native';
import { createPersistedStorage, type PrefsFile } from './local-storage';
import { anyZone } from './zones';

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

if (Platform.OS === 'ios') Intl.DateTimeFormat = anyZone(Intl.DateTimeFormat, zoneOffset);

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
