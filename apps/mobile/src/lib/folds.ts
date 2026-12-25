/** Which sections are folded away, remembered on this phone. */
import { useMemo } from 'react';

import { textPref } from './prefs';

export function foldsPref(key: string) {
  const pref = textPref(key);
  return function useFolds(): { folded: (id: string) => boolean; toggle: (id: string) => void } {
    const raw = pref.use();
    return useMemo(() => {
      const ids = new Set(raw.split(' ').filter(Boolean));
      return {
        folded: (id) => ids.has(id),
        toggle: (id) => {
          const next = new Set(ids);
          if (!next.delete(id)) next.add(id);
          pref.set([...next].join(' '));
        },
      };
    }, [raw]);
  };
}
