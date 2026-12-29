/**
 * Habit occurrence engine: evaluates RRULE strings (§4: rrule.js, stored in
 * habits.rrule) into civil occurrence dates.
 *
 * Occurrences are floating 'YYYY-MM-DD' dates anchored at an explicit
 * dtstart date (the habit's creation date) — rrule's implicit "dtstart =
 * now" default is never reachable, keeping core pure and runs deterministic.
 * All rrule math happens at UTC midnight; user-zone semantics enter only
 * through day bucketing (§7.2), which already produced the dates that
 * completions carry.
 */
// rrule ships an ESM build (`module`) AND a CJS `main` but no `exports` map,
// so it resolves DIFFERENTLY per environment: raw Node/tsx loads the CJS main
// (RRule only reachable via the default = module.exports), while a bundler
// (Vite) loads the ESM build (RRule is a named export, no default). A
// namespace import + runtime default/named fallback works in both.
import * as rruleModule from 'rrule';

import type { IsoDate } from '../domain/primitives';
import { isoDateToUtcMs, utcMsToIsoDate } from '../time/dates';

type RRuleExports = { RRule: typeof import('rrule').RRule };
const { RRule } = (rruleModule as { default?: RRuleExports }).default ?? (rruleModule as unknown as RRuleExports);
type RRuleInstance = InstanceType<typeof RRule>;

/** Rules read, by `<dtstart>|<rrule>`: a habit's never changes but by editing it. */
const ruleCache = new Map<string, RRuleInstance>();
/** Date lists given, by `<dtstart>|<from>|<to>|<rrule>`: a streak asks for the same one until the day turns. */
const datesCache = new Map<string, readonly IsoDate[]>();
/** Entries kept in each (all forgotten together when full); many times any one person's habits. */
const CACHE_CAP = 256;

/**
 * SEC-4/F7: habits recur on human cadences — daily through yearly. The
 * sub-daily frequencies exist in RFC 5545 but have no meaning for a habit, and
 * they are the whole DoS: `FREQ=SECONDLY` over a multi-year window materialises
 * tens of millions of `Date` objects inside `rule.between()`.
 *
 * That matters beyond the author's own session, because
 * `runAggregatesRecomputeAll` walks EVERY user sequentially in one nightly job —
 * so one such habit stalls recompute for everyone on the node.
 */
const ALLOWED_FREQUENCIES = ['YEARLY', 'MONTHLY', 'WEEKLY', 'DAILY'] as const;
/** Their values in rrule's numeric enum, which is what a parsed rule holds. */
const ALLOWED_FREQUENCY_VALUES: ReadonlySet<number> = new Set(
  ALLOWED_FREQUENCIES.map((name) => RRule[name] as unknown as number),
);

/**
 * SEC-4/F7: ceiling on occurrences materialised from a single rule. ~10 years of
 * daily occurrences; far past any real habit window, far below a memory event.
 */
export const MAX_OCCURRENCES = 4_000;

/**
 * SEC-4/F7: can this RRULE be safely expanded for a habit? Used at the COMMAND
 * boundary (habit.create/update) so an unsupported rule is rejected on the way
 * in rather than throwing later inside a shared nightly job.
 */
export function isSupportedHabitRrule(rruleString: string): boolean {
  let options: ReturnType<typeof RRule.parseString>;
  try {
    options = RRule.parseString(rruleString);
  } catch {
    return false;
  }
  return options.freq !== undefined && ALLOWED_FREQUENCY_VALUES.has(options.freq as unknown as number);
}

function ruleFor(rruleString: string, dtstart: IsoDate): RRuleInstance {
  const key = `${dtstart}|${rruleString}`;
  const cached = ruleCache.get(key);
  if (cached) return cached;
  let options: ReturnType<typeof RRule.parseString>;
  try {
    options = RRule.parseString(rruleString);
  } catch (error) {
    throw new TypeError(`occurrenceDates: invalid RRULE "${rruleString}"`, {
      cause: error,
    });
  }
  // Reject sub-daily frequencies BEFORE constructing the rule. `options.freq` is
  // rrule's numeric enum, so compare against the allowed names' values.
  if (options.freq === undefined || !ALLOWED_FREQUENCY_VALUES.has(options.freq as unknown as number)) {
    throw new TypeError(
      `occurrenceDates: RRULE frequency is not supported for habits (allowed: ${ALLOWED_FREQUENCIES.join(', ')}) — "${rruleString}"`,
    );
  }
  const rule = new RRule(
    {
      ...options,
      dtstart: new Date(isoDateToUtcMs(dtstart)),
    },
    true, // rrule's own result cache is never read by the call below
  );
  if (ruleCache.size >= CACHE_CAP) ruleCache.clear();
  ruleCache.set(key, rule);
  return rule;
}

/**
 * Occurrence dates within [from, to] (inclusive). Dates before dtstart never
 * occur. Deterministic: identical inputs ⇒ identical output.
 */
export function occurrenceDates(
  rruleString: string,
  dtstart: IsoDate,
  from: IsoDate,
  to: IsoDate,
): IsoDate[] {
  if (to < from) return [];
  const key = `${dtstart}|${from}|${to}|${rruleString}`;
  const kept = datesCache.get(key);
  if (kept) return kept.slice();
  const rule = ruleFor(rruleString, dtstart);
  // SEC-4/F7: the iterator form lets us stop at MAX_OCCURRENCES; the plain
  // `between()` would materialise the whole set before we could bound it.
  const out: IsoDate[] = [];
  rule.between(new Date(isoDateToUtcMs(from)), new Date(isoDateToUtcMs(to)), true, (date) => {
    out.push(utcMsToIsoDate(date.getTime()));
    return out.length < MAX_OCCURRENCES;
  });
  if (datesCache.size >= CACHE_CAP) datesCache.clear();
  datesCache.set(key, out.slice());
  return out;
}
