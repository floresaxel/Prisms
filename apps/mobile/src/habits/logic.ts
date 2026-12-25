/** What a habit asks, how it stands, and which days a press means. Pure: the same rules as the web's habit card. */
import { addDays, bucketDate, daysBetween, periodStart, weekStart, type IsoDate } from '@prisms/core';
import { weekdayLongOf, weekdayOf } from '@prisms/ui/model/agenda-days';
import { dayText } from '@prisms/ui/model/day-text';
import { hm, isDailyMode, minutesBetween, PERIOD_NOUN, PERIOD_THIS, weeksToNext, type PeriodMark, type StreakMode } from '@prisms/ui/model/habit-board';
import { tr } from '@prisms/ui/model/terms';
import type { BoardEntry } from '@prisms/ui/model/use-habit-board';

import type { PentState } from '../ui/marks';

const PER: Record<string, string> = { day: 'a day', week: 'a week', month: 'a month', quarter: 'a quarter', year: 'a year' };

/** "20 min a day", "2h a week on Prisms", "Every week". */
export function askText(e: BoardEntry): string {
  const h = e.view.habit;
  const noun = PERIOD_NOUN[e.mode];
  if (e.quota !== null) return `${hm(e.quota)} ${PER[noun]} on ${e.view.quota?.nodeTitle ?? tr('its vision')}`;
  const base = e.target ? (isDailyMode(e.mode) ? `${e.target} min a day` : `${e.target} min, once ${PER[noun]}`) : `Every ${noun}`;
  if (e.kind === 'skill') return `${base}${h.mastery_target_hours ? `, mastery at ${h.mastery_target_hours}h` : ''}`;
  return base + (h.streak_mode === 'perfect_planned' ? ', planned sessions only' : '');
}

const onDay = (d: IsoDate, today: IsoDate): string => {
  const ago = daysBetween(d, today);
  return ago <= 0 ? 'today' : ago === 1 ? 'yesterday' : ago < 7 ? `on ${weekdayLongOf(d)}` : `on ${dayText(d, today, true)}`;
};

/** How the current period stands, in a few words. */
export function standText(e: BoardEntry, today: IsoDate): string {
  const v = e.view;
  if (v.quota) return e.met ? `${hm(v.quota.minutes)}, done` : `${hm(v.quota.minutes)} of ${hm(v.quota.quotaMinutes)}`;
  if (e.met) {
    if (isDailyMode(e.mode)) return e.target && v.todayMinutes >= e.target ? `Done, ${hm(v.todayMinutes)}` : 'Done';
    const on = e.marks.at(-1)?.doneOn;
    return on ? `Done ${onDay(on, today)}` : `Done ${PERIOD_THIS[e.mode]}`;
  }
  if (e.target) return `${hm(v.todayMinutes)} of ${hm(e.target)}`;
  if (isDailyMode(e.mode)) return 'Every day';
  if (e.mode === 'weekly') {
    const left = daysBetween(today, addDays(weekStart(today), 6));
    return left ? `${left + 1} days left` : 'Last day';
  }
  return `Not yet ${PERIOD_THIS[e.mode]}`;
}

/** "12 days in a row", or nothing when there is no streak worth saying. */
export function streakText(n: number, mode: StreakMode): string | null {
  return n < 2 ? null : `${n} ${PERIOD_NOUN[mode]}s in a row`;
}

/** A skill's level, the share of the way to the next one, and when it comes at the last 4 weeks' pace. */
export function skillOf(e: BoardEntry, today: IsoDate) {
  const p = e.view.practice;
  const levels = e.view.habit.level_thresholds_hours;
  const prev = p.level > 0 ? (levels[p.level - 1] ?? 0) : 0;
  const next = p.nextThresholdHours;
  const frac = next !== null && next > prev ? (p.hours - prev) / (next - prev) : 1;
  const { pace, weeks } = weeksToNext(p.hours, next, minutesBetween(e.history, addDays(today, -27), today));
  const mastery = e.view.habit.mastery_target_hours;
  return { level: p.level, hours: p.hours, next, frac, pace, weeks, mastery: mastery ? Math.min(1, p.hours / mastery) : null };
}

/** A day met by the clock (a target reached, a time goal crossed): no check-off to take back. */
export function byClock(e: BoardEntry, date: IsoDate): boolean {
  const d = e.history.days.find((x) => x.date === date);
  if (!d || !d.done) return false;
  return e.quota !== null || (e.target !== null && d.minutes >= e.target);
}

/** The current period was met by the clock. */
export function metByClock(e: BoardEntry, today: IsoDate): boolean {
  if (!e.met) return false;
  return e.quota !== null || byClock(e, isDailyMode(e.mode) ? today : (e.marks.at(-1)?.doneOn ?? today));
}

/**
 * What a press on a met period takes back: every check-off that met it. The clock's
 * minutes are never touched. `mark` null means the one `day`.
 */
export function daysMet(e: BoardEntry, mark: PeriodMark | null, day: IsoDate): IsoDate[] {
  const inside = (d: IsoDate) => (mark ? d >= mark.start && d <= mark.end : d === day);
  const found = e.history.days.filter((d) => d.done && inside(d.date)).map((d) => d.date);
  return found.length > 0 ? found : [day];
}

export interface Slot {
  key: string;
  label: string;
  current: boolean;
  state: PentState;
  mark: PeriodMark | null;
  /** The day a press checks off or takes back; null when only the clock can meet it. */
  day: IsoDate | null;
  /** Said by a screen reader. */
  said: string;
  /** Checked off on a later day than the one it counts for. */
  late: boolean;
}

const slotLabel = (mode: StreakMode, start: IsoDate): string => {
  const month = Number(start.slice(5, 7));
  if (mode === 'weekly') return `${Number(start.slice(8, 10))}/${month}`;
  if (mode === 'monthly') return ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][month - 1]!;
  if (mode === 'quarterly') return `Q${Math.floor((month - 1) / 3) + 1}`;
  return start.slice(0, 4);
};

/** The last seven periods: days for a daily habit, weeks (months…) for the others. */
export function slotsOf(e: BoardEntry, today: IsoDate, zone: { timezone: string; dayResetHour: number }): Slot[] {
  const clockOnly = e.kind === 'time';
  const checkedOn = (at: string): IsoDate => bucketDate(at, zone.dayResetHour, zone.timezone);
  if (isDailyMode(e.mode)) {
    return Array.from({ length: 7 }, (_, i): Slot => {
      const date = addDays(today, i - 6);
      const day = e.history.days.find((d) => d.date === date);
      const current = i === 6;
      const active = day?.active === true;
      const done = day?.done === true;
      return {
        key: date,
        label: current ? 'Today' : weekdayOf(date).slice(0, 2),
        current,
        state: !active ? 'none' : done ? 1 : current ? e.progress : (day?.progress ?? 0),
        mark: e.marks.find((m) => m.start === date) ?? null,
        day: active && !clockOnly && !(done && byClock(e, date)) ? date : null,
        said: `${current ? 'Today' : weekdayLongOf(date)}: ${!active ? 'before it started' : done ? 'done' : 'not done'}`,
        late: day?.checkedAt != null && checkedOn(day.checkedAt) !== date,
      };
    });
  }
  const marks = e.marks.slice(-7);
  const before = Array.from({ length: 7 - marks.length }, (_, i): Slot => ({ key: `before-${i}`, label: '', current: false, state: 'none', mark: null, day: null, said: 'Before it started', late: false }));
  return [
    ...before,
    ...marks.map((m): Slot => {
      const clocked = m.met && (e.quota !== null || (m.doneOn !== null && byClock(e, m.doneOn)));
      const inside = e.history.days.filter((d) => d.active && d.date >= m.start && d.date <= m.end);
      const at = inside.find((d) => d.date === m.doneOn)?.checkedAt ?? [...inside].reverse().find((d) => d.checkedAt)?.checkedAt ?? null;
      return {
        key: m.start,
        label: m.current ? 'Now' : slotLabel(e.mode, m.start),
        current: m.current,
        state: m.met ? 1 : m.current ? e.progress : m.progress,
        mark: m,
        day: clockOnly || clocked ? null : m.met ? m.doneOn : m.current ? today : m.end,
        said: `${m.current ? `This ${PERIOD_NOUN[e.mode]}` : m.start}: ${m.met ? 'done' : 'not done'}`,
        late: at !== null && checkedOn(at) > m.end,
      };
    }),
  ];
}

// ── the consistency map ──────────────────────────────────────────────────────

export interface MapCell {
  date: IsoDate;
  /** Before it started, a day of a period met on another day, or a shade 0…4. */
  kind: 'none' | 'covered' | 'level';
  level: 0 | 1 | 2 | 3 | 4;
  text: string;
  done: boolean;
  /** Pressing it can change it. */
  editable: boolean;
}

const levelOf = (p: number): MapCell['level'] => (p <= 0 ? 0 : p >= 1 ? 4 : p > 2 / 3 ? 3 : p > 1 / 3 ? 2 : 1);

/** One habit's days, or (with none picked) how much of all daily habits was done each day. */
export function mapCells(entries: readonly BoardEntry[], pick: BoardEntry | null, first: IsoDate, today: IsoDate): Map<IsoDate, MapCell> {
  const out = new Map<IsoDate, MapCell>();
  if (pick) {
    const met = new Set(pick.marks.filter((m) => m.met).map((m) => m.start));
    for (const day of pick.history.days) {
      if (day.date < first) continue;
      const clocked = byClock(pick, day.date);
      const logged = day.minutes > 0 ? `, ${hm(day.minutes)} clocked` : '';
      const base = { date: day.date, done: day.done, editable: day.active && !clocked && pick.kind !== 'time' };
      if (!day.active) out.set(day.date, { ...base, kind: 'none', level: 0, text: 'Before it started' });
      else if (day.done) out.set(day.date, { ...base, kind: 'level', level: 4, text: `${clocked ? 'Done by the clock' : 'Done'}${logged}` });
      else if (!isDailyMode(pick.mode) && met.has(periodStart(day.date, pick.mode))) out.set(day.date, { ...base, kind: 'covered', level: 0, text: `Done on another day of that ${PERIOD_NOUN[pick.mode]}${logged}` });
      else {
        const p = pick.quota !== null ? Math.min(1, day.minutes / pick.quota) : day.progress;
        out.set(day.date, { ...base, kind: 'level', level: levelOf(p), text: `${pick.quota !== null || pick.target !== null ? `${Math.round(p * 100)}% of the goal` : 'Not done'}${logged}` });
      }
    }
    return out;
  }
  const daily = entries.filter((e) => isDailyMode(e.mode));
  const base = daily.length > 0 ? daily : entries;
  const sums = new Map<IsoDate, { sum: number; done: number; n: number }>();
  for (const e of base) {
    for (const day of e.history.days) {
      if (day.date < first || day.date > today || !day.active) continue;
      const c = sums.get(day.date) ?? { sum: 0, done: 0, n: 0 };
      c.n += 1;
      c.sum += day.progress;
      if (day.done) c.done += 1;
      sums.set(day.date, c);
    }
  }
  for (let d = first; d <= today; d = addDays(d, 1)) {
    const c = sums.get(d);
    if (!c) out.set(d, { date: d, kind: 'none', level: 0, text: 'No habits yet', done: false, editable: false });
    else out.set(d, { date: d, kind: 'level', level: levelOf(c.sum / c.n), text: `${c.done} of ${c.n} done`, done: c.done === c.n, editable: false });
  }
  return out;
}
