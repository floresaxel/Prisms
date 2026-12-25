/**
 * `localStorage` for the phone.
 *
 * The platform keeps its per-device choices (language, clock format, the break
 * you are on, the remembered account…) in `localStorage`, read synchronously
 * while rendering. React Native has none, so this puts the same small interface
 * over one JSON file, held in memory: reads never touch the disk, a write is
 * saved a moment later, and all of the shared code runs unchanged.
 *
 * Pure but for the `PrefsFile` it is given, so it is unit-tested without a phone.
 */

/** Where the values are kept between launches. */
export interface PrefsFile {
  read(): string | null;
  write(text: string): void;
}

export interface PersistedStorage extends Storage {
  /** Save now (the app is going to the background). */
  flush(): void;
}

const SAVE_AFTER_MS = 120;

function parse(text: string | null): Map<string, string> {
  if (text === null) return new Map();
  try {
    const value: unknown = JSON.parse(text);
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      return new Map(Object.entries(value).filter((e): e is [string, string] => typeof e[1] === 'string'));
    }
  } catch {
    /* a file cut short: start over with the defaults rather than not at all */
  }
  return new Map();
}

export function createPersistedStorage(file: PrefsFile): PersistedStorage {
  let stored: string | null = null;
  try {
    stored = file.read();
  } catch {
    /* unreadable: the same as nothing saved */
  }
  const values = parse(stored);
  let timer: ReturnType<typeof setTimeout> | null = null;

  const save = () => {
    timer = null;
    try {
      file.write(JSON.stringify(Object.fromEntries(values)));
    } catch {
      /* a full disk loses a preference, not the app */
    }
  };
  const touch = () => {
    timer ??= setTimeout(save, SAVE_AFTER_MS);
  };

  return {
    get length() {
      return values.size;
    },
    key: (i) => [...values.keys()][i] ?? null,
    getItem: (k) => values.get(String(k)) ?? null,
    setItem: (k, v) => {
      const next = String(v);
      if (values.get(String(k)) === next) return;
      values.set(String(k), next);
      touch();
    },
    removeItem: (k) => {
      if (values.delete(String(k))) touch();
    },
    clear: () => {
      if (values.size === 0) return;
      values.clear();
      touch();
    },
    flush: () => {
      if (timer === null) return;
      clearTimeout(timer);
      save();
    },
  };
}
