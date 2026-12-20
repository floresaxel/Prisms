/**
 * Settings › Time & schedule › Reserved hours: the stretches of every day kept
 * free of scheduled work (`user_settings.reserved_hours`). The Agenda stripes
 * them, and the scheduler places nothing in them.
 *
 * One 24-hour bar shows the whole day: reserved stretches are striped, the
 * hours left for work are plain. Drag a stretch's edge to move that end, drag
 * the stretch itself to move it whole, click an open hour to reserve it. Under
 * the bar, one row per stretch takes typed times ("8pm", "20:30", "0730") and
 * steps 15 minutes with the arrow keys (an hour with Shift).
 *
 * A stretch that ends at or before it starts runs overnight (8 PM → 8 AM, the
 * default). Every change saves straight away, as the rest of Settings does,
 * once the drag or the typing is done; the list saved is normalized (stretches
 * that overlap or touch become one), and "Reset" goes back to the default.
 */
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';

import { normalizeReserved, reservedLength, windowsFromReserved, type ReservedRange } from '@prisms/core';
import { Ic } from '@prisms/ui';

import type { ClockFormat } from '../clock-format';
import { formatClockTime } from '../time-format';

const DAY = 1440;
const STEP = 15;
const MIN_LEN = STEP;
const MAX_LEN = DAY - STEP;
const MAX = 12;
/** Arrow-key steps wait this long for the next press before saving. */
const KEY_SAVE_MS = 450;

const mod = (m: number) => ((m % DAY) + DAY) % DAY;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const snap = (m: number) => Math.round(m / STEP) * STEP;

/** A minute of the day as the app writes times (8:00 pm, or 20:00). */
const at = (min: number, fmt: ClockFormat) => formatClockTime(Math.floor(mod(min) / 60), mod(min) % 60, fmt);

/** "12h", "1h 30m", "45m". */
export function lengthText(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h === 0) return `${m}m`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

/**
 * A typed time → minutes from midnight, or null when it is not a time.
 * Takes 20:30, 8:30pm, 8.30 p, 830, 2030, 8pm, 20, noon, midnight, 24:00.
 */
export function parseTime(text: string): number | null {
  const s = text.trim().toLowerCase().replace(/\s+/g, '').replace(/\./g, ':');
  if (!s) return null;
  if (s === 'noon') return 720;
  if (s === 'midnight') return 0;
  const m = /^(\d{1,2})(?::?(\d{2}))?(a|am|p|pm)?$/.exec(s);
  if (!m) return null;
  let h = Number(m[1]);
  const min = m[2] === undefined ? 0 : Number(m[2]);
  const suffix = m[3];
  if (min > 59) return null;
  if (suffix) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (suffix.startsWith('p') ? 12 : 0);
  } else if (h === 24 && min === 0) {
    return 0;
  } else if (h > 23) {
    return null;
  }
  return h * 60 + min;
}

/** "Work is scheduled 8:00 am – 12:00 pm, 1:00 pm – 8:00 pm.": the hours left for work, for the hint under the list. */
export function openHoursText(reserved: readonly ReservedRange[], fmt: ClockFormat): string {
  const open = windowsFromReserved(reserved);
  if (open.length === 0) return 'No hours are left for scheduled work.';
  if (open.length === 1 && open[0]!.startMinute === 0 && open[0]!.endMinute === DAY) return 'Work can be scheduled at any hour.';
  return `Work is scheduled ${open.map((w) => `${at(w.startMinute, fmt)} – ${at(w.endMinute, fmt)}`).join(', ')}.`;
}

/** Where a range sits on the bar: one piece, or two when it runs past midnight. */
function pieces(r: ReservedRange): { left: number; width: number }[] {
  const len = reservedLength(r);
  if (len === 0) return [];
  if (r.start + len <= DAY) return [{ left: r.start, width: len }];
  return [
    { left: r.start, width: DAY - r.start },
    { left: 0, width: r.start + len - DAY },
  ];
}

/** The bar's scale: every three hours, short ("6a", or "06"). */
const scaleLabel = (h: number, fmt: ClockFormat) => {
  if (fmt === '24h') return String(h % 24).padStart(2, '0');
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}${h % 24 < 12 ? 'a' : 'p'}`;
};

type Grab = 'start' | 'end' | 'move';

/** A time that reads like text and edits like a field: type it, or step it with ↑ ↓. */
function TimeInput({
  minute,
  fmt,
  label,
  testId,
  onType,
  onStep,
  onFocusChange,
}: {
  minute: number;
  fmt: ClockFormat;
  label: string;
  testId: string;
  onType: (m: number) => void;
  onStep: (m: number) => void;
  onFocusChange: (on: boolean) => void;
}) {
  const [draft, setDraftState] = useState<string | null>(null);
  // read synchronously: Enter settles, then the blur it causes must find nothing left to settle
  const draftRef = useRef<string | null>(null);
  const setDraft = (d: string | null) => {
    draftRef.current = d;
    setDraftState(d);
  };
  const [bad, setBad] = useState(false);
  const shown = draft ?? at(minute, fmt);

  const settle = (): void => {
    const text = draftRef.current;
    if (text === null) return;
    const m = parseTime(text);
    setDraft(null);
    if (m === null) {
      setBad(true);
      window.setTimeout(() => setBad(false), 600);
      return;
    }
    if (m !== mod(minute)) onType(m);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      settle();
      e.currentTarget.blur();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setDraft(null);
      e.currentTarget.blur();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const step = e.shiftKey ? 60 : STEP;
      const base = (draftRef.current !== null ? parseTime(draftRef.current) : null) ?? minute;
      // to the next mark on the grid, so 8:10 steps to 8:15, not 8:25
      const next = e.key === 'ArrowUp' ? Math.floor(base / step) * step + step : Math.ceil(base / step) * step - step;
      setDraft(null);
      onStep(mod(next));
      // keep the text selected so typing replaces it
      const el = e.currentTarget;
      requestAnimationFrame(() => el.select());
    }
  };

  return (
    <input
      className={`px-rh-time${fmt === '12h' ? ' px-rh-time--12' : ''}${bad ? ' is-bad' : ''}`}
      value={shown}
      aria-label={label}
      data-testid={testId}
      inputMode="text"
      autoComplete="off"
      spellCheck={false}
      onFocus={(e) => {
        onFocusChange(true);
        e.currentTarget.select();
      }}
      onBlur={() => {
        onFocusChange(false);
        settle();
      }}
      onChange={(e) => setDraft(e.target.value)}
      onKeyDown={onKeyDown}
    />
  );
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
  const [rows, setRows] = useState<ReservedRange[]>(() => value.map((r) => ({ ...r })));
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  // a stretch being dragged or typed in is the user's: a synced value never lands under it
  const busy = useRef(false);
  const valueKey = JSON.stringify(value);
  useEffect(() => {
    if (!busy.current) setRows(value.map((r) => ({ ...r })));
    // keyed on the content, not the array's identity (a fresh array each sync)
  }, [valueKey]);

  const pending = useRef<{ timer: number; next: ReservedRange[] } | null>(null);
  const saveNow = (next: ReservedRange[]) => {
    if (pending.current) window.clearTimeout(pending.current.timer);
    pending.current = null;
    void onSave(next);
  };
  // leaving Settings mid-step still saves the last step
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  useEffect(
    () => () => {
      if (!pending.current) return;
      window.clearTimeout(pending.current.timer);
      void onSaveRef.current(pending.current.next);
    },
    [],
  );

  const invalid = rows.some((r) => r.start === r.end);
  /** Save a finished change: normalized (overlaps merged), unless a stretch has no length. */
  const show = (next: ReservedRange[]) => {
    rowsRef.current = next;
    setRows(next);
  };
  const commit = (next: ReservedRange[]) => {
    if (next.some((r) => r.start === r.end)) {
      show(next);
      return;
    }
    const clean = normalizeReserved(next);
    show(clean);
    saveNow(clean);
  };
  /** Show a step now, save once the steps stop (arrow keys). */
  const commitSoon = (next: ReservedRange[]) => {
    show(next);
    if (pending.current) window.clearTimeout(pending.current.timer);
    if (next.some((r) => r.start === r.end)) {
      pending.current = null;
      return;
    }
    pending.current = { next, timer: window.setTimeout(() => commit(next), KEY_SAVE_MS) };
  };

  const setEdge = (i: number, edge: 'start' | 'end', m: number, soon: boolean) => {
    // the latest rows, not this render's: key repeats land before React re-renders
    const next = rowsRef.current.map((r, j) => (j === i ? { ...r, [edge]: edge === 'end' && m === 0 && r.start !== 0 ? DAY : m } : r));
    (soon ? commitSoon : commit)(next);
  };
  const remove = (i: number) => commit(rows.filter((_, j) => j !== i));
  const addAt = (from: number) => commit([...rows, { start: from, end: from + 60 > DAY ? (from + 60) % DAY : from + 60 }]);
  const add = () => {
    // an hour still open: noon (a lunch break) when it is free, else the first open hour
    const open = windowsFromReserved(rows).filter((w) => w.endMinute - w.startMinute >= 60);
    const noon = open.find((w) => w.startMinute <= 720 && w.endMinute >= 780);
    addAt(noon ? 720 : (open[0]?.startMinute ?? 720));
  };

  // ── the bar ────────────────────────────────────────────────────────────────
  const barRef = useRef<HTMLDivElement>(null);
  const [hot, setHot] = useState<number | null>(null);
  const [grab, setGrab] = useState<{ i: number; edge: Grab } | null>(null);
  const [ghost, setGhost] = useState<number | null>(null);

  const minuteAt = (clientX: number): number => {
    const r = barRef.current?.getBoundingClientRect();
    if (!r || r.width === 0) return 0;
    return clamp(((clientX - r.left) / r.width) * DAY, 0, DAY);
  };
  const isReserved = (m: number) => rows.some((r) => pieces(r).some((p) => m >= p.left && m < p.left + p.width));

  const startGrab = (e: ReactPointerEvent<HTMLElement>, i: number, edge: Grab) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    if (edge !== 'move') el.focus({ preventScroll: true });
    const width = barRef.current?.getBoundingClientRect().width ?? 1;
    const orig = rowsRef.current[i]!;
    const len = reservedLength(orig);
    const x0 = e.clientX;
    let moved = false;
    busy.current = true;
    setGrab({ i, edge });
    setGhost(null);

    const move = (ev: PointerEvent) => {
      const d = ((ev.clientX - x0) / width) * DAY;
      if (Math.abs(ev.clientX - x0) > 2) moved = true;
      let next: ReservedRange;
      if (edge === 'move') {
        const start = mod(snap(orig.start + d));
        next = { start, end: mod(start + len) === 0 && start !== 0 ? DAY : mod(start + len) };
      } else if (edge === 'start') {
        // the end stays put; the length keeps between 15 minutes and a day less 15
        const keep = clamp(snap(len - d), MIN_LEN, MAX_LEN);
        next = { start: mod(orig.start + len - keep), end: orig.end };
      } else {
        const keep = clamp(snap(len + d), MIN_LEN, MAX_LEN);
        const end = mod(orig.start + keep);
        next = { start: orig.start, end: end === 0 ? DAY : end };
      }
      const cur = rowsRef.current;
      if (cur[i]!.start === next.start && cur[i]!.end === next.end) return;
      show(cur.map((r, j) => (j === i ? next : r)));
    };
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      busy.current = false;
      setGrab(null);
      if (moved) commit(rowsRef.current);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  const onHandleKey = (e: ReactKeyboardEvent<HTMLElement>, i: number, edge: 'start' | 'end') => {
    const dir = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    if (dir === 0) return;
    e.preventDefault();
    const r = rowsRef.current[i]!;
    const len = reservedLength(r);
    const d = dir * (e.shiftKey ? 60 : STEP);
    if (edge === 'start') {
      const keep = clamp(len - d, MIN_LEN, MAX_LEN);
      setEdge(i, 'start', mod(r.start + len - keep), true);
    } else {
      const keep = clamp(len + d, MIN_LEN, MAX_LEN);
      setEdge(i, 'end', mod(r.start + keep), true);
    }
  };

  const pct = (m: number) => `${(m / DAY) * 100}%`;
  const ghostFrom = ghost === null ? null : clamp(Math.floor(ghost / 60) * 60, 0, DAY - 60);
  const canAdd = rows.length < MAX;

  return (
    <div className="px-reserved" data-testid="settings-reserved">
      <div className={`px-rh${grab ? ' is-grabbing' : ''}`} onPointerLeave={() => setGhost(null)}>
        <div
          ref={barRef}
          className="px-rh-track"
          data-testid="reserved-bar"
          onPointerMove={(e) => {
            if (grab || !canAdd) return;
            const m = minuteAt(e.clientX);
            setGhost(isReserved(m) ? null : m);
          }}
          onPointerLeave={() => setGhost(null)}
          onClick={(e) => {
            if (!canAdd) return;
            const m = minuteAt(e.clientX);
            if (isReserved(m)) return;
            setGhost(null);
            addAt(clamp(Math.floor(m / 60) * 60, 0, DAY - 60));
          }}
        >
          {ghostFrom !== null && (
            <div className="px-rh-ghost" style={{ left: pct(ghostFrom), width: pct(60) }} aria-hidden>
              <Ic name="plus" size={12} />
            </div>
          )}
          {rows.map((r, i) =>
            pieces(r).map((p, k) => (
              <div
                key={`${i}-${k}`}
                className={`px-rh-seg${hot === i || grab?.i === i ? ' is-hot' : ''}`}
                data-testid={`reserved-seg-${i}`}
                style={{ left: pct(p.left), width: pct(p.width) }}
                title={`${at(r.start, timeFormat)} – ${at(r.end, timeFormat)}`}
                onPointerEnter={() => setHot(i)}
                onPointerLeave={() => setHot((h) => (h === i ? null : h))}
                onPointerDown={(e) => startGrab(e, i, 'move')}
                onClick={(e) => e.stopPropagation()}
              />
            )),
          )}
        </div>
        {rows.map((r, i) =>
          (['start', 'end'] as const).map((edge) => {
            const m = edge === 'start' ? r.start : r.end;
            // an end at midnight sits at the bar's right edge, a start there at its left
            const left = edge === 'end' && mod(m) === 0 ? DAY : mod(m);
            const active = grab?.i === i && (grab.edge === edge || grab.edge === 'move');
            return (
              <div
                key={`${i}-${edge}`}
                role="slider"
                tabIndex={0}
                className={`px-rh-handle${active ? ' is-active' : ''}${hot === i ? ' is-hot' : ''}`}
                style={{ left: pct(left) }}
                aria-label={`reserved stretch ${i + 1} ${edge === 'start' ? 'from' : 'to'}`}
                aria-valuemin={0}
                aria-valuemax={DAY}
                aria-valuenow={mod(m)}
                aria-valuetext={at(m, timeFormat)}
                data-testid={`reserved-${i}-handle-${edge}`}
                onPointerDown={(e) => startGrab(e, i, edge)}
                onPointerEnter={() => setHot(i)}
                onPointerLeave={() => setHot((h) => (h === i ? null : h))}
                onKeyDown={(e) => onHandleKey(e, i, edge)}
                onFocus={() => {
                  busy.current = true;
                  setHot(i);
                }}
                onBlur={() => {
                  busy.current = false;
                  setHot((h) => (h === i ? null : h));
                }}
              >
                <span className="px-rh-tip">{at(m, timeFormat)}</span>
              </div>
            );
          }),
        )}
        <div className="px-rh-scale" aria-hidden>
          {[0, 3, 6, 9, 12, 15, 18, 21, 24].map((h) => (
            <span key={h} style={{ left: pct(h * 60) }}>
              {scaleLabel(h, timeFormat)}
            </span>
          ))}
        </div>
      </div>

      {rows.length === 0 && <div className="px-muted px-reserved-none">None: work can land at any hour. Click the bar to reserve an hour.</div>}
      {rows.length > 0 && (
        <div className="px-rh-list">
          {rows.map((r, i) => {
            const len = reservedLength(r);
            const overnight = r.start !== r.end && r.end % DAY !== 0 && r.end <= r.start;
            return (
              <div
                className={`px-rh-row${hot === i || grab?.i === i ? ' is-hot' : ''}`}
                key={i}
                data-testid={`reserved-${i}`}
                onPointerEnter={() => setHot(i)}
                onPointerLeave={() => setHot((h) => (h === i ? null : h))}
              >
                <span className="px-rh-sw" aria-hidden />
                <TimeInput
                  minute={r.start}
                  fmt={timeFormat}
                  label={`reserved stretch ${i + 1} from`}
                  testId={`reserved-${i}-start`}
                  onType={(m) => setEdge(i, 'start', m, false)}
                  onStep={(m) => setEdge(i, 'start', m, true)}
                  onFocusChange={(on) => {
                    busy.current = on;
                    setHot(on ? i : null);
                  }}
                />
                <Ic name="chevr" size={12} className="px-rh-arrow" />
                <TimeInput
                  minute={r.end}
                  fmt={timeFormat}
                  label={`reserved stretch ${i + 1} to`}
                  testId={`reserved-${i}-end`}
                  onType={(m) => setEdge(i, 'end', m, false)}
                  onStep={(m) => setEdge(i, 'end', m, true)}
                  onFocusChange={(on) => {
                    busy.current = on;
                    setHot(on ? i : null);
                  }}
                />
                <span className="px-rh-len">
                  {r.start === r.end ? '—' : lengthText(len)}
                  {overnight && <span className="px-reserved-tag">overnight</span>}
                </span>
                <button
                  type="button"
                  className="px-btn px-btn--ghost px-btn--icon px-rh-x"
                  aria-label={`remove reserved stretch ${i + 1}`}
                  data-testid={`reserved-${i}-remove`}
                  onClick={() => remove(i)}
                >
                  <Ic name="x" size={13} />
                </button>
              </div>
            );
          })}
        </div>
      )}
      {invalid && <div className="px-tz-err" data-testid="settings-reserved-error">A stretch needs different start and end times.</div>}
      <div className="px-reserved-foot">
        <button type="button" className="px-btn px-btn--ghost px-rh-add" data-testid="reserved-add" disabled={!canAdd} onClick={add}>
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
