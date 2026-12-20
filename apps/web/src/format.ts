import { tr } from './terms';
/** Small display formatters (a UI concern — core stays free of locale/format). */

/**
 * Re-exported so every screen keeps importing tones from `../format`: the tone
 * function itself now lives in `@prisms/ui` because mobile's day map has to
 * tint the same project the same colour (MOBILE_TODAY_PLAN D7).
 */
export { projectTone, type DotTone } from '@prisms/ui';

/** Elapsed milliseconds → `h:mm:ss` (or `m:ss` under an hour). */
export function formatElapsed(ms: number): string {
  const total = Math.floor(ms / 1000);
  const s = total % 60;
  const m = Math.floor(total / 60) % 60;
  const h = Math.floor(total / 3600);
  const pad = (n: number) => n.toString().padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** A machine-readable command rejection code → a human, actionable message (§7.13, M9). */
export function rejectionMessage(code: string | undefined): string {
  switch (code) {
    case 'E_TIMER_LIMIT':
      return 'Five timers are already running — clock out of one before starting another.';
    case 'E_STALE_SUGGESTION':
      return 'That suggestion was superseded by a newer plan and could not be accepted.';
    case 'E_SUGGESTION_OVERLAPS_ANCHOR':
      return 'That suggestion overlaps a locked block, so it could not be accepted.';
    case 'E_BLOCKED_TASK':
      return tr('That task is blocked — use “Force clock in” to override the blocker.');
    case 'E_CLIENT_TOO_OLD':
      return 'This app version is too old to sync that change. Please update Prisms.';
    case 'E_DEPENDENCY_REJECTED':
      return 'A change this one depended on was rejected, so this was rolled back.';
    case 'E_DONE_IMMUTABLE':
      return tr('That task is already done, so the change was rolled back.');
    case 'E_PARSE':
      // the app checks every change before sending it, so a server that cannot
      // read one is almost always a server older than the app (mid-update)
      return 'The server could not read that change, so it was undone. If Prisms was just updated, try again in a moment.';
    default:
      return `Change rejected${code ? ` (${code})` : ''} and reverted.`;
  }
}

/**
 * The "time logged" note shown for a task or a project: `1h 30m logged`, with
 * `· 75% of duration` when it has a duration budget, else `nothing logged yet`.
 */
export function loggedText(loggedMinutes: number, budgetMinutes: number | null): string {
  const logged = Math.round(loggedMinutes);
  if (logged <= 0) return 'nothing logged yet';
  const base = `${formatMinutes(logged)} logged`;
  return budgetMinutes !== null && budgetMinutes > 0 ? `${base} · ${Math.round((logged / budgetMinutes) * 100)}% of duration` : base;
}

/**
 * How much time is logged, for "… logged" labels: `formatMinutes`, except that a
 * session under a minute old reads `<1m` (not `0m`) — it has started.
 */
export function loggedAmount(min: number): string {
  return min > 0 && min < 0.5 ? '<1m' : formatMinutes(min);
}

/** A signed minute count → human duration, e.g. `1h 30m`, `45m`, `−20m` (over). */
export function formatMinutes(min: number): string {
  const sign = min < 0 ? '−' : '';
  const abs = Math.round(Math.abs(min));
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  if (h > 0) return `${sign}${h}h ${m}m`;
  return `${sign}${m}m`;
}
