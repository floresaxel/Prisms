/**
 * `date.toLocaleDateString(locale, options)`, through formatters that are kept: the
 * built-in makes a new one on every call, which costs far more than using it, and a
 * list of rows or a map of days asks for the same few again and again.
 */
const formatters = new Map<string, Intl.DateTimeFormat>();

/** `options` must name the parts to show (day, month…), as every caller's does. */
export function dateText(date: Date, locale: string | undefined, options: Intl.DateTimeFormatOptions): string {
  if (Number.isNaN(date.getTime())) return 'Invalid Date';
  // in the device's own zone, its offset is part of the key: the zone can change while the app is open
  const key = `${locale ?? ''}|${options.timeZone ?? date.getTimezoneOffset()}|${options.weekday ?? ''}|${options.day ?? ''}|${options.month ?? ''}|${options.year ?? ''}`;
  let f = formatters.get(key);
  if (!f) formatters.set(key, (f = new Intl.DateTimeFormat(locale, options)));
  return f.format(date);
}