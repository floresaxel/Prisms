/**
 * Dates in any time zone, on an iPhone (pure; put in place there by `install.ts`).
 *
 * **Names.** A place can have two names in the time zone database, an old and a new one:
 * Asia/Calcutta is Asia/Kolkata. Browsers and Android take either. iOS takes one of
 * them and throws at the other, and it doesn't know the `US/…`, `Canada/…` and
 * `Etc/…` ones at all. The account's zone comes from whatever the computer calls it,
 * and every date in the app is worked out in it, so one name iOS doesn't like would
 * be the end of the app.
 *
 * So a name that is turned down is tried by its other names. A name nobody knows is
 * still an error: that is how a typed one is found out (`isValidTimezone`).
 *
 * **Hours.** Which day something belongs to is read off a clock written with 24
 * hours. The formatter iOS has for that can be overruled by the phone's own
 * "24-Hour Time" switch, whatever it is asked for, and then one in the afternoon is
 * 1. So that one clock is not left to it: iOS only says how far a zone is ahead of
 * UTC, and the digits are worked out here.
 */

/** Names of the same place, whichever of them iOS happens to know. */
const SAME: readonly (readonly string[])[] = [
  ['Africa/Asmera', 'Africa/Asmara'],
  ['America/Buenos_Aires', 'America/Argentina/Buenos_Aires'],
  ['America/Catamarca', 'America/Argentina/Catamarca', 'America/Argentina/ComodRivadavia'],
  ['America/Coral_Harbour', 'America/Atikokan'],
  ['America/Cordoba', 'America/Argentina/Cordoba', 'America/Rosario'],
  ['America/Godthab', 'America/Nuuk'],
  ['America/Indianapolis', 'America/Indiana/Indianapolis', 'America/Fort_Wayne', 'US/East-Indiana'],
  ['America/Jujuy', 'America/Argentina/Jujuy'],
  ['America/Louisville', 'America/Kentucky/Louisville'],
  ['America/Mendoza', 'America/Argentina/Mendoza'],
  ['Asia/Calcutta', 'Asia/Kolkata'],
  ['Asia/Dacca', 'Asia/Dhaka'],
  ['Asia/Katmandu', 'Asia/Kathmandu'],
  ['Asia/Macao', 'Asia/Macau'],
  ['Asia/Rangoon', 'Asia/Yangon'],
  ['Asia/Saigon', 'Asia/Ho_Chi_Minh'],
  ['Asia/Tel_Aviv', 'Asia/Jerusalem'],
  ['Asia/Istanbul', 'Europe/Istanbul'],
  ['Atlantic/Faeroe', 'Atlantic/Faroe'],
  ['Europe/Kiev', 'Europe/Kyiv'],
  ['Europe/Nicosia', 'Asia/Nicosia'],
  ['Pacific/Enderbury', 'Pacific/Kanton'],
  ['Pacific/Ponape', 'Pacific/Pohnpei'],
  ['Pacific/Truk', 'Pacific/Chuuk'],
  ['US/Alaska', 'America/Anchorage'],
  ['US/Aleutian', 'America/Adak'],
  ['US/Arizona', 'America/Phoenix'],
  ['US/Central', 'America/Chicago'],
  ['US/Eastern', 'America/New_York'],
  ['US/Hawaii', 'Pacific/Honolulu'],
  ['US/Indiana-Starke', 'America/Indiana/Knox'],
  ['US/Michigan', 'America/Detroit'],
  ['US/Mountain', 'America/Denver'],
  ['US/Pacific', 'America/Los_Angeles'],
  ['US/Samoa', 'Pacific/Pago_Pago'],
  ['Canada/Atlantic', 'America/Halifax'],
  ['Canada/Central', 'America/Winnipeg'],
  ['Canada/Eastern', 'America/Toronto'],
  ['Canada/Mountain', 'America/Edmonton'],
  ['Canada/Newfoundland', 'America/St_Johns'],
  ['Canada/Pacific', 'America/Vancouver'],
  ['Canada/Saskatchewan', 'America/Regina'],
  ['Canada/Yukon', 'America/Whitehorse'],
  ['Etc/UTC', 'UTC', 'GMT', 'Etc/GMT', 'Etc/UCT', 'Etc/Universal', 'Etc/Zulu', 'Etc/Greenwich'],
];

const othersOf = (() => {
  const by = new Map<string, readonly string[]>();
  for (const names of SAME) for (const n of names) by.set(n.toLowerCase(), names.filter((x) => x !== n));
  return (name: string): readonly string[] => by.get(name.toLowerCase()) ?? [];
})();

type Formatter = typeof Intl.DateTimeFormat;
/** How many seconds the clocks of a zone are ahead of UTC at a moment (epoch ms); null for a zone that doesn't exist. */
export type OffsetOf = (zone: string, at: number) => number | null;

const CLOCK: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' };
const DATE_AND_CLOCK: Intl.DateTimeFormatOptions = { year: 'numeric', month: '2-digit', day: '2-digit', ...CLOCK };
const asksFor = (fields: object, what: object): boolean => {
  const given = Object.entries(fields).filter(([, v]) => v !== undefined);
  return given.length === Object.keys(what).length && given.every(([k, v]) => (what as Record<string, unknown>)[k] === v);
};

/** The 24-hour clock of a zone, with the date before it when that is asked for too. Null for any other wish. */
function plainClock(Native: Formatter, offsetOf: OffsetOf, locale: Intl.LocalesArgument, options: Intl.DateTimeFormatOptions & { timeZone: string }): Intl.DateTimeFormat | null {
  const { timeZone, hourCycle, hour12, ...fields } = options;
  if (hourCycle !== 'h23' && !(hourCycle === undefined && hour12 === false)) return null;
  const dated = asksFor(fields, DATE_AND_CLOCK);
  // Britain writes the same clock, but another date
  if (!(dated && locale === 'en-US') && !(asksFor(fields, CLOCK) && (locale === 'en-US' || locale === 'en-GB'))) return null;
  if (offsetOf(timeZone, 0) === null) return null;

  const formatToParts = (date?: Date | number): Intl.DateTimeFormatPart[] => {
    const at = Number(date ?? Date.now());
    if (!Number.isFinite(at)) throw new RangeError('Invalid time value');
    const wall = new Date(at + (offsetOf(timeZone, at) ?? 0) * 1000);
    const two = (n: number) => String(n).padStart(2, '0');
    const literal = (value: string): Intl.DateTimeFormatPart => ({ type: 'literal', value });
    const clock: Intl.DateTimeFormatPart[] = [{ type: 'hour', value: two(wall.getUTCHours()) }, literal(':'), { type: 'minute', value: two(wall.getUTCMinutes()) }];
    if (!dated) return clock;
    return [{ type: 'month', value: two(wall.getUTCMonth() + 1) }, literal('/'), { type: 'day', value: two(wall.getUTCDate()) }, literal('/'), { type: 'year', value: String(wall.getUTCFullYear()) }, literal(', '), ...clock];
  };
  const own = {
    formatToParts,
    format: (date?: Date | number) => formatToParts(date).map((p) => p.value).join(''),
    resolvedOptions: () => ({ locale: String(locale), calendar: 'gregory', numberingSystem: 'latn', timeZone, hourCycle: 'h23', hour12: false, ...fields }),
  };
  return Object.create(Native.prototype, Object.fromEntries(Object.entries(own).map(([k, value]) => [k, { value }]))) as Intl.DateTimeFormat;
}

/** `Native`, that takes a time zone by any of its names and always gets a 24-hour clock right. */
export function anyZone(Native: Formatter, offsetOf: OffsetOf | null = null): Formatter {
  /** What each name turned out to be called here. */
  const known = new Map<string, string>();

  const make = (locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions): Intl.DateTimeFormat => {
    const asked = options?.timeZone;
    if (typeof asked !== 'string') return new Native(locales, options);
    const clock = offsetOf && plainClock(Native, offsetOf, locales, { ...options, timeZone: asked });
    if (clock) return clock;
    const zone = known.get(asked) ?? asked;
    try {
      return new Native(locales, { ...options, timeZone: zone });
    } catch (refused) {
      // iOS takes the phone's own zone, whatever it is called, once it has been asked what that is
      new Native();
      for (const name of [asked, ...othersOf(asked)]) {
        try {
          const made = new Native(locales, { ...options, timeZone: name });
          known.set(asked, name);
          return made;
        } catch {
          /* not that one either */
        }
      }
      throw refused;
    }
  };

  // called with and without `new`, like the real one
  const Tolerant = function DateTimeFormat(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
    return make(locales, options);
  } as unknown as Formatter;
  Object.defineProperty(Tolerant, 'prototype', { value: Native.prototype });
  Tolerant.supportedLocalesOf = Native.supportedLocalesOf.bind(Native);
  return Tolerant;
}
