/**
 * Settings › Time & schedule › Reserved hours: the stretches of every day kept
 * free of scheduled work (`user_settings.reserved_hours`). The Agenda stripes
 * them while a task is dragged, and the scheduler places nothing in them.
 *
 * Each stretch is a from–to pair in quarter hours; one that ends at or before
 * it starts runs overnight (8:00 PM → 8:00 AM, the default). Every change saves
 * straight away, as the rest of Settings does. The whole list is written each
 * time, and "Reset" goes back to the default.
 */
import { useEffect, useState } from 'react';

import { windowsFromReserved, type ReservedRange } from '@prisms/core';
import { Ic } from '@prisms/ui';

import type { ClockFormat } from '../clock-format';
import { formatClockTime } from '../time-format';

const STEP = 15;
const TIMES = Array.from({ length: 1440 / STEP }, (_, i) => i * STEP);
const MAX = 12;

/** A minute of the day as the app writes times (8:00 pm, or 20:00). */
const at = (min: number, fmt: ClockFormat) => formatClockTime(Math.floor(min / 60) % 24, min % 60, fmt);

/** "Work is scheduled 8:00 am – 12:00 pm, 1:00 pm – 8:00 pm.": the hours left for work, for the hint under the list. */
export function openHoursText(reserved: readonly ReservedRange[], fmt: ClockFormat): string {
  const open = windowsFromReserved(reserved);
  if (open.length === 0) return 'No hours are left for scheduled work.';
  if (open.length === 1 && open[0]!.startMinute === 0 && open[0]!.endMinute === 1440) return 'Work can be scheduled at any hour.';
  return `Work is scheduled ${open.map((w) => `${at(w.startMinute, fmt)} – ${at(w.endMinute, fmt)}`).join(', ')}.`;
}

export function ReservedHoursField({
  value,
  isDefault,
  timeFormat,
  onSave,
}: {
  value: readonly ReservedRange[];
  isDefault: boolean;
  timeFormat: ClockFormat;
  /** The whole new list, or null to go back to the default. */
  onSave: (next: ReservedRange[] | null) => void | Promise<void>;
}) {
  // edited here, saved once it is valid (a stretch whose ends meet saves nothing)
  const [rows, setRows] = useState<ReservedRange[]>(() => value.map((r) => ({ ...r })));
  useEffect(() => setRows(value.map((r) => ({ ...r }))), [value]);

  const invalid = rows.some((r) => r.start === r.end);
  const commit = (next: ReservedRange[]) => {
    setRows(next);
    if (next.some((r) => r.start === r.end)) return;
    void onSave(next);
  };
  const set = (i: number, patch: Partial<ReservedRange>) => commit(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const remove = (i: number) => commit(rows.filter((_, j) => j !== i));
  const add = () => {
    // an hour in time still open: noon (a lunch break) when it is free, else the first open hour
    const open = windowsFromReserved(rows);
    const noon = open.find((w) => w.startMinute <= 720 && w.endMinute >= 780);
    const from = noon ? 720 : (open[0]?.startMinute ?? 720);
    commit([...rows, { start: from, end: (from + 60) % 1440 }]);
  };

  const option = (m: number) => (
    <option key={m} value={String(m)}>
      {at(m, timeFormat)}
    </option>
  );

  return (
    <div className="px-reserved" data-testid="settings-reserved">
      {rows.length === 0 && <div className="px-muted px-reserved-none">None: work can land at any hour.</div>}
      {rows.map((r, i) => (
        <div className="px-reserved-row" key={i} data-testid={`reserved-${i}`}>
          <select
            className="px-select"
            aria-label={`reserved stretch ${i + 1} from`}
            data-testid={`reserved-${i}-start`}
            value={String(r.start)}
            onChange={(e) => set(i, { start: Number(e.target.value) })}
          >
            {TIMES.map(option)}
          </select>
          <span className="px-muted">to</span>
          <select
            className="px-select"
            aria-label={`reserved stretch ${i + 1} to`}
            data-testid={`reserved-${i}-end`}
            value={String(r.end % 1440)}
            onChange={(e) => set(i, { end: Number(e.target.value) })}
          >
            {TIMES.map(option)}
          </select>
          {r.end <= r.start && r.end !== r.start && <span className="px-reserved-tag">overnight</span>}
          <button type="button" className="px-btn px-btn--ghost px-btn--icon" aria-label={`remove reserved stretch ${i + 1}`} data-testid={`reserved-${i}-remove`} onClick={() => remove(i)}>
            <Ic name="x" size={13} />
          </button>
        </div>
      ))}
      {invalid && <div className="px-tz-err" data-testid="settings-reserved-error">A stretch needs different start and end times.</div>}
      <div className="px-reserved-foot">
        <button type="button" className="px-btn" data-testid="reserved-add" disabled={rows.length >= MAX} onClick={add}>
          <Ic name="plus" size={13} /> Add reserved hours
        </button>
        {!isDefault && (
          <button type="button" className="px-btn px-btn--ghost" data-testid="reserved-reset" onClick={() => void onSave(null)}>
            Reset to {at(1200, timeFormat)} – {at(480, timeFormat)}
          </button>
        )}
      </div>
      <div className="px-set-hint" data-testid="settings-reserved-open">{invalid ? '' : openHoursText(rows, timeFormat)}</div>
    </div>
  );
}
