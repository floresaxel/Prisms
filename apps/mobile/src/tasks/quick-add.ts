/**
 * Reading a task the way it is said: "Call the plumber tomorrow 2pm 30m #kitchen".
 *
 * Pure. What it recognises is taken out of the title and shown as chips, and a
 * chip taken off puts its words back (`ignore`), so a wrong guess costs one tap.
 * It guesses only where the words can hardly mean anything else: "sun" is a day
 * at the end of a line or after "on", never in "sun cream".
 */
import { addDays, parseDay } from '@prisms/ui/model/day-text';

export type QuickPart = 'due' | 'time' | 'minutes' | 'project';

export interface QuickAdd {
  /** What is left once the parts are taken out. */
  title: string;
  /** YYYY-MM-DD */
  due: string | null;
  /** HH:MM, 24-hour */
  time: string | null;
  minutes: number | null;
  /** The words after `#`, to look a project up with. */
  project: string | null;
}

const DAYS = 'monday|tuesday|wednesday|thursday|friday|saturday|sunday';
const DAYS_SHORT = 'mon|tues?|wed|thur?s?|fri|sat|sun';
const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const LEAD = '(?:(?:on|by|due|this|next|for)\\s+)*';
const EDGE = '(?=$|[\\s,.;!?)])';
const START = '(?<=^|[\\s(])';

const re = (body: string) => new RegExp(`${START}${body}${EDGE}`, 'i');

/** Curly quotes are what an iPhone makes of straight ones. */
const PROJECT = /(?<=^|\s)#(?:["“”„]([^"“”„]+)["“”]|([^\s#"“”„]+))/;
const CLOCK_12 = re('(?:(?:at|from|@)\\s*)?(1[0-2]|0?[1-9])(?::([0-5]\\d))?\\s?(am|pm|a\\.m\\.|p\\.m\\.)');
const CLOCK_24 = re('(?:(?:at|from|@)\\s*)?([01]?\\d|2[0-3]):([0-5]\\d)');
const CLOCK_AT = re('(?:at|@)\\s*(1[0-2]|[1-9])');
const LENGTH_BOTH = re('(?:for\\s+)?(\\d{1,2})\\s?h(?:ours?|rs?)?\\s?(?:and\\s+)?([0-5]?\\d)\\s?(?:m(?:in(?:ute)?s?)?)?');
const LENGTH_H = re('(?:for\\s+)?(\\d{1,2}(?:[.,]\\d{1,2})?)\\s?(?:h|hrs?|hours?)');
const LENGTH_M = re('(?:for\\s+)?(\\d{1,3})\\s?(?:m|mins?|minutes?)');
const LENGTH_WORDS = re('(?:for\\s+)?(half an hour|an hour and a half|an hour)');

const DUE: readonly RegExp[] = [
  re(`${LEAD}(today|tonight|tomorrow|tmrw|tmr)`),
  re(`${LEAD}(\\d{4}-\\d{2}-\\d{2})`),
  re(`${LEAD}(\\d{1,2}(?:st|nd|rd|th)?\\s(?:${MONTHS})(?:\\s\\d{4})?)`),
  re(`${LEAD}((?:${MONTHS})\\s\\d{1,2}(?:st|nd|rd|th)?(?:,?\\s\\d{4})?)`),
  re('in\\s+(an?|\\d{1,2})\\s(days?|weeks?|months?)'),
  re('(next (?:week|month))'),
  re(`${LEAD}(${DAYS})`),
  // short day names only where they can't be an ordinary word
  re(`(?:on|by|due|this|next)\\s+(${DAYS_SHORT})`),
  new RegExp(`(?<=\\s)(${DAYS_SHORT})$`, 'i'),
];

const pad = (n: number) => String(n).padStart(2, '0');

function dueOf(m: RegExpExecArray, today: string): string | null {
  const [whole, first, unit] = m as unknown as [string, string, string | undefined];
  const word = first.toLowerCase();
  if (word === 'today' || word === 'tonight') return today;
  if (/^tom|^tm/.test(word)) return addDays(today, 1);
  if (word === 'next week') return addDays(today, ((8 - new Date(`${today}T00:00:00Z`).getUTCDay()) % 7) || 7);
  if (word === 'next month') return parseDay('1m', today);
  if (unit !== undefined && /^(day|week|month)/i.test(unit)) return parseDay(`${/^an?$/i.test(first) ? 1 : first}${unit[0]!.toLowerCase()}`, today);
  const day = parseDay(word.replace(/(\d)(st|nd|rd|th)\b/, '$1'), today);
  // "next friday" said on a wednesday is the one after this week's
  if (day !== null && /\bnext\s+\S+$/i.test(whole) && /^[a-z]+$/.test(word)) {
    const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
    const untilMonday = ((8 - dow) % 7) || 7;
    return day < addDays(today, untilMonday) ? addDays(day, 7) : day;
  }
  return day;
}

export function parseQuickAdd(text: string, today: string, ignore: ReadonlySet<QuickPart> = new Set()): QuickAdd {
  let left = text;
  const cut = (m: RegExpExecArray) => {
    left = `${left.slice(0, m.index)} ${left.slice(m.index + m[0].length)}`;
  };
  const out: QuickAdd = { title: '', due: null, time: null, minutes: null, project: null };

  if (!ignore.has('project')) {
    const m = PROJECT.exec(left);
    if (m) {
      out.project = (m[1] ?? m[2]!.replace(/[_-]+/g, ' ')).trim() || null;
      cut(m);
    }
  }
  if (!ignore.has('time')) {
    const m12 = CLOCK_12.exec(left);
    const m24 = m12 ? null : CLOCK_24.exec(left);
    const mAt = m12 || m24 ? null : CLOCK_AT.exec(left);
    if (m12) {
      const h = (Number(m12[1]) % 12) + (/^p/i.test(m12[3]!) ? 12 : 0);
      out.time = `${pad(h)}:${m12[2] ?? '00'}`;
      cut(m12);
    } else if (m24) {
      out.time = `${pad(Number(m24[1]))}:${m24[2]}`;
      cut(m24);
    } else if (mAt) {
      // "at 3" is the afternoon, "at 9" the morning
      const h = Number(mAt[1]);
      out.time = `${pad(h < 7 ? h + 12 : h)}:00`;
      cut(mAt);
    }
  }
  if (!ignore.has('minutes')) {
    const both = LENGTH_BOTH.exec(left);
    const h = both ? null : LENGTH_H.exec(left);
    const m = both || h ? null : LENGTH_M.exec(left);
    const words = both || h || m ? null : LENGTH_WORDS.exec(left);
    const hit = both ?? h ?? m ?? words;
    if (hit) {
      const minutes = both
        ? Number(both[1]) * 60 + Number(both[2])
        : h
          ? Math.round(Number(h[1]!.replace(',', '.')) * 60)
          : m
            ? Number(m[1])
            : { 'half an hour': 30, 'an hour': 60, 'an hour and a half': 90 }[words![1]!.toLowerCase()]!;
      if (minutes > 0 && minutes <= 24 * 60) {
        out.minutes = minutes;
        cut(hit);
      }
    }
  }
  if (!ignore.has('due')) {
    for (const pattern of DUE) {
      const m = pattern.exec(left.trimEnd());
      if (!m) continue;
      const due = dueOf(m, today);
      if (due === null) continue;
      out.due = due;
      cut(m);
      break;
    }
  }

  out.title = left
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;!?])/g, '$1')
    .replace(/^[\s,;–-]+|[\s,;–-]+$/g, '')
    .trim();
  // only parts and no words ("tomorrow"): then those words are the title
  if (out.title === '' && text.trim() !== '' && ignore.size < 4) return parseQuickAdd(text, today, new Set<QuickPart>(['due', 'time', 'minutes', 'project']));
  return out;
}
