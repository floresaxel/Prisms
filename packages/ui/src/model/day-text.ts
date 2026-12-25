/**
 * Dates as the project details card types and reads them. Every date is an ISO
 * day ("2027-01-22"), handled in UTC so no timezone can move it by a day.
 */

const DAY_MS = 86_400_000;
export const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const MONTH_LONG = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const ms = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const isoOf = (t: number) => new Date(t).toISOString().slice(0, 10);
export const addDays = (iso: string, n: number) => isoOf(ms(iso) + Math.round(n) * DAY_MS);
export const daysBetween = (a: string, b: string) => Math.round((ms(b) - ms(a)) / DAY_MS);

/** "22 January" — with the year once it is far from today. `short` gives "22 Jan". */
export function dayText(iso: string, today: string, short = false): string {
  const d = new Date(ms(iso));
  const far = Math.abs(daysBetween(today, iso)) > 300 ? ` ${d.getUTCFullYear()}` : '';
  return `${d.getUTCDate()} ${(short ? MONTH_SHORT : MONTH_LONG)[d.getUTCMonth()]}${far}`;
}

/** The month after `ym` ("2026-12" → "2027-01"); `n` months on for any other step. */
export function shiftMonth(ym: string, n = 1): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return isoOf(Date.UTC(y, m - 1 + n, 1)).slice(0, 7);
}

/**
 * What can be typed into a date field: "22 jan", "jan 22", "22 jan 2027",
 * "fri", "today", "tomorrow", "+2w", "3d", "2027-01-22". Null when it is not a date.
 * A day and month with no year is the next one of them, unless it was a few months ago.
 */
export function parseDay(raw: string, today: string): string | null {
  const t = raw.trim().toLowerCase();
  if (!t) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return Number.isNaN(ms(t)) || isoOf(ms(t)) !== t ? null : t;
  if (t === 'today') return today;
  if (t === 'tomorrow') return addDays(today, 1);
  // only unit words: "20 dec" is a date, not twenty days
  const rel = t.match(/^\+?(\d+)\s*(d|days?|w|wks?|weeks?|m|mos?|months?)$/);
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2]![0];
    if (unit === 'm') {
      const [y, m, d] = today.split('-').map(Number) as [number, number, number];
      const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
      return isoOf(Date.UTC(y, m - 1 + n, Math.min(d, last)));
    }
    return addDays(today, n * (unit === 'w' ? 7 : 1));
  }
  if (/^[a-z]+$/.test(t)) {
    const wd = WEEKDAYS.findIndex((w) => t.startsWith(w));
    if (wd >= 0) return addDays(today, (wd - new Date(ms(today)).getUTCDay() + 7) % 7 || 7);
  }
  let day: string | undefined;
  let mon: string | undefined;
  let year: string | undefined;
  const dm = t.match(/^(\d{1,2})\s*([a-z]{3})[a-z]*\.?,?(?:\s+(\d{4}))?$/);
  const md = t.match(/^([a-z]{3})[a-z]*\.?\s*(\d{1,2})(?:,?\s+(\d{4}))?$/);
  if (dm) [, day, mon, year] = dm;
  else if (md) [, mon, day, year] = md;
  if (!day || !mon) return null;
  const mo = MONTH_SHORT.findIndex((x) => x.toLowerCase() === mon);
  if (mo < 0) return null;
  const at = (y: number) => {
    const t2 = Date.UTC(y, mo, Number(day));
    return new Date(t2).getUTCMonth() === mo ? isoOf(t2) : null;
  };
  if (year) return at(Number(year));
  const y = Number(today.slice(0, 4));
  const thisYear = at(y);
  if (!thisYear) return null;
  return daysBetween(today, thisYear) < -120 ? at(y + 1) : thisYear;
}

/** The days a month grid shows, Monday first: whole weeks, the days of other months marked. */
export function monthCells(ym: string): { iso: string; inMonth: boolean }[] {
  const first = `${ym}-01`;
  const lead = (new Date(ms(first)).getUTCDay() + 6) % 7;
  const [y, m] = ym.split('-').map(Number) as [number, number];
  const n = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells: { iso: string; inMonth: boolean }[] = [];
  for (let i = 0; i < Math.ceil((lead + n) / 7) * 7; i++) {
    const iso = addDays(first, i - lead);
    cells.push({ iso, inMonth: iso.slice(0, 7) === ym });
  }
  return cells;
}

export function monthTitle(ym: string): string {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return `${MONTH_LONG[m - 1]} ${y}`;
}
