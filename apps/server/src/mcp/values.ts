/**
 * How the MCP tools read what an assistant gives them and write what they answer:
 * days and times in the account's own timezone, ids in whatever form is at hand,
 * and answers without the empty fields.
 */
import { addDays, asEpochMillis, bucketDate, localInstant, localParts, type EpochMillis, type IsoDate } from '@prisms/core';
import { z } from 'zod';

/** Something the assistant can put right; its message is the tool's answer. */
export class ToolError extends Error {
  override readonly name = 'ToolError';
}

// --- parameters shared by many tools ------------------------------------------------

/** An item: its uuid, a task's short id ("#143", "#T3-144") or its exact title. */
export const itemRef = z.string().trim().min(1).max(500);
export const daySchema = z.string().trim().min(1).max(20);
export const timeSchema = z.string().trim().min(1).max(40);

export const ITEM = 'its id, a task\'s short id ("#143"), or its exact title';
export const DAY = 'YYYY-MM-DD, or "today", "tomorrow", "yesterday"';
export const TIME = 'local time in the account\'s timezone, "YYYY-MM-DDTHH:mm", or an ISO time with an offset';

// --- days and times --------------------------------------------------------------------

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_TIME = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?$/;
const HAS_OFFSET = /(?:Z|[+-]\d{2}:?\d{2})$/i;

const realDay = (day: string): boolean => {
  const ms = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(ms) && new Date(ms).toISOString().slice(0, 10) === day;
};

export function parseDay(raw: string, today: IsoDate): IsoDate {
  const s = raw.trim().toLowerCase();
  if (s === 'today') return today;
  if (s === 'tomorrow') return addDays(today, 1);
  if (s === 'yesterday') return addDays(today, -1);
  if (!ISO_DAY.test(s) || !realDay(s)) throw new ToolError(`"${raw}" is not a day. Give ${DAY}.`);
  return s;
}

/** An instant from a local wall time (the account's timezone) or an ISO time with an offset. */
export function parseTime(raw: string, timezone: string): EpochMillis {
  const s = raw.trim();
  const local = LOCAL_TIME.exec(s);
  if (local) {
    const [, day, hh, mm] = local as unknown as [string, string, string, string];
    const hour = Number(hh);
    const minute = Number(mm);
    if (realDay(day) && hour < 24 && minute < 60) return localInstant(day, hour, timezone, minute);
  } else if (HAS_OFFSET.test(s)) {
    const ms = Date.parse(s);
    if (!Number.isNaN(ms)) return asEpochMillis(ms);
  }
  throw new ToolError(`"${raw}" is not a time. Give ${TIME}.`);
}

const pad = (n: number): string => String(n).padStart(2, '0');

/** "2026-12-28T14:05-05:00": an instant as the user's clock shows it, still exact to the minute. */
export function localTime(at: string | number, timezone: string): string {
  const ms = asEpochMillis(typeof at === 'number' ? at : Date.parse(at));
  const p = localParts(ms, timezone);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  const offset = Math.round((wall - Math.floor(ms / 60_000) * 60_000) / 60_000);
  const abs = Math.abs(offset);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}${offset < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`;
}

/** The calendar day (midnight to midnight) an instant falls on: what the Agenda's columns are. */
export const calendarDay = (at: number, timezone: string): IsoDate => bucketDate(asEpochMillis(at), 0, timezone);

/** A calendar day's start and end. */
export function dayBounds(day: IsoDate, timezone: string): { start: EpochMillis; end: EpochMillis } {
  return { start: localInstant(day, 0, timezone), end: localInstant(addDays(day, 1), 0, timezone) };
}

export const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;

/** "08:30" from minutes past midnight. */
export const clock = (minutes: number): string => `${pad(Math.floor(minutes / 60) % 24)}:${pad(minutes % 60)}`;

/** Minutes past midnight from "08:30" ("24:00" is midnight). */
export function parseClock(raw: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(raw.trim());
  const minutes = m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
  if (!m || Number(m[2]) > 59 || minutes > 1440) throw new ToolError(`"${raw}" is not a clock time. Give HH:mm, for example "08:30".`);
  return minutes % 1440;
}

// --- answers --------------------------------------------------------------------------

/**
 * `value` without what says nothing: null, undefined, '' and empty lists or objects,
 * at any depth. An empty list at the top stays: there it is the answer ("none").
 */
export function lean(value: unknown, top = true): unknown {
  if (Array.isArray(value)) return value.map((v) => lean(v, false));
  if (value === null || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [k, raw] of Object.entries(value)) {
    const v = lean(raw, false);
    if (v === null || v === undefined || v === '') continue;
    if (Array.isArray(v) ? v.length === 0 && !top : typeof v === 'object' && Object.keys(v as object).length === 0) continue;
    out[k] = v;
  }
  return out;
}

/** `o` without `key`. */
export function without<T extends object, K extends string>(o: T, key: K): Omit<T, K> {
  return Object.fromEntries(Object.entries(o).filter(([k]) => k !== key)) as Omit<T, K>;
}

export const round = (n: number, digits = 0): number => {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};
export const hours = (minutes: number): number => round(minutes / 60, 2);

/**
 * The time on the clock, where it is not what counts: a session counts by its focus and
 * shares time with timers beside it, so a total alone reads as less than was worked.
 */
export const clockedHours = (clocked: number, counted: number): number | null => (Math.abs(clocked - counted) >= 1 ? hours(clocked) : null);

/** A page of `items`, and how many there are when that is not all of them. */
export function page<T>(items: readonly T[], limit: number, offset = 0): { items: T[]; total: number; next_offset?: number } {
  const slice = items.slice(offset, offset + limit);
  const end = offset + slice.length;
  return { items: slice, total: items.length, ...(end < items.length ? { next_offset: end } : {}) };
}

const cut = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
export const oneLine = (s: string, max = 160): string => cut(s.replace(/\s+/g, ' ').trim(), max);
