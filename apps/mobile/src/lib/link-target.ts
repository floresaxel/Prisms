/**
 * What a `prisms://` link asks for (pure; following it is `links.tsx`).
 *
 *   today · agenda · habits · note · add?text=… · task/<id> · clock-out · resume · connect?server=…
 */
import { addressFromLink } from '../session/address';

export type LinkTarget =
  | { kind: 'today' | 'agenda' | 'habits' | 'note' | 'clock-out' | 'resume' }
  | { kind: 'add'; text: string }
  | { kind: 'task'; id: string }
  | { kind: 'connect'; origin: string };

/** Null for anything that isn't one of ours. */
export function readLink(url: string): LinkTarget | null {
  const m = /^prisms:\/\/([a-z-]+)(?:\/([^?#]*))?(?:\?([^#]*))?/i.exec(url);
  if (!m) return null;
  const [, name, rest = '', query = ''] = m;
  switch (name!.toLowerCase()) {
    case 'today':
    case 'agenda':
    case 'habits':
    case 'note':
    case 'clock-out':
    case 'resume':
      return { kind: name!.toLowerCase() as 'today' };
    case 'add': {
      const text = /(?:^|&)text=([^&]*)/.exec(query)?.[1] ?? '';
      try {
        return { kind: 'add', text: decodeURIComponent(text.replace(/\+/g, ' ')) };
      } catch {
        return { kind: 'add', text: '' };
      }
    }
    case 'task':
      return /^[0-9a-f-]{16,64}$/i.test(rest) ? { kind: 'task', id: rest } : null;
    case 'connect': {
      const origin = addressFromLink(url);
      return origin === null ? null : { kind: 'connect', origin };
    }
    default:
      return null;
  }
}
