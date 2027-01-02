/** When the server says no to a change: what it was, and why, without the codes. */
import { rejectionMessage } from '@prisms/ui/model/format';

const WHY: Record<string, string> = {
  E_NOT_FOUND: 'What it was about is no longer there, so it was undone.',
  E_TIMER_NOT_RUNNING: 'That timer had already been stopped somewhere else.',
  E_TIMER_ALREADY_RUNNING: 'A timer was already running for it.',
  E_CYCLE: 'It would have made a circle of things waiting for each other.',
  E_ANCHORED_IMMUTABLE: 'That time is locked on the agenda. Unlock it first.',
  E_COMPLETION_BLOCKED: 'Something before it is not done yet.',
  E_RATE_LIMITED: 'Too many changes at once. Try again in a minute.',
  E_INVALID_INTERVAL: 'It has to end after it starts.',
  E_MAX_VISIONS: 'You have as many visions as Prisms holds. Finish or delete one first.',
  E_PERSONAL_VISION: 'The Personal vision always stays.',
};

export function refusedWhy(code: string | undefined): string {
  const said = (code && WHY[code]) || rejectionMessage(code);
  // a refusal newer than this app: its code would say nothing to anyone
  return /\bE_[A-Z]/.test(said) ? 'Your computer could not accept it, so it was undone.' : said;
}

const WHAT: readonly (readonly [RegExp, string])[] = [
  [/^timer\.clock_in/, 'Starting a timer'],
  [/^timer\.clock_out/, 'Stopping a timer'],
  [/^(timer|break)\./, 'A change to your clocked time'],
  [/^block\./, 'A change to the agenda'],
  [/^edge\./, 'A link between two things'],
  [/^habit\./, 'A change to a habit'],
  [/^(journal|period_note)\./, 'A change to a note'],
  [/^(settings|timezone)\./, 'A change to your settings'],
  [/^(rule|blocker)\./, 'A change to an automation'],
  [/^node\.check_off/, 'Finishing a task'],
  [/^(node|activity|step)\./, 'A change to your plan'],
];

/** The server's own title names the command ("timer.review rejected (E_…)"); this says it in words. */
export const refusedWhat = (title: string): string => `${WHAT.find(([is]) => is.test(title))?.[1] ?? 'A change'} was not accepted`;

/** The reason inside an item's detail, in words; codes are looked up. */
export function reasonOf(detail: string): string | null {
  if (detail === '') return null;
  try {
    const d = JSON.parse(detail) as Record<string, unknown> | null;
    // the server's own reason for a refusal is written for a log, with ids in it
    if (typeof d?.['reject_code'] === 'string') return refusedWhy(d['reject_code']);
    return typeof d?.['reason'] === 'string' && d['reason'] !== '' ? d['reason'] : null;
  } catch {
    return detail;
  }
}
