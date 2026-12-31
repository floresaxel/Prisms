/**
 * The small controls the habit composer and the habit sheet share: a segmented
 * choice, a − / value / + stepper you can also type into, a pressable chip, the
 * day a habit began, and a labelled row.
 */
import { useEffect, useState, type ReactNode } from 'react';

import { HABIT_STARTS_MIN, type IsoDate } from '@prisms/core';
import { Ic } from '@prisms/ui';

import { dateText } from '../date-text';

/** "Today", "Mon, 1 Dec", with the year when it is not this one. */
export function startText(day: IsoDate, today: IsoDate): string {
  if (day === today) return 'Today';
  const year = day.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' as const };
  return dateText(new Date(`${day}T12:00:00Z`), undefined, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC', ...year });
}

/**
 * The day a habit began: today, or earlier when it was kept before it was added here.
 * A whole day up to today is taken as it is picked or typed; anything else snaps back
 * when the field is left.
 */
export function StartDay({ value, today, onChange, testId }: { value: IsoDate; today: IsoDate; onChange: (day: IsoDate) => void; testId: string }) {
  const [draft, setDraft] = useState<string>(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <span className="px-hb-day">
      <Ic name="cal" />
      <span className="px-hb-day-txt" aria-hidden="true">{startText(value, today)}</span>
      <input
        type="date"
        className="px-hb-day-in"
        aria-label="The day it started"
        data-testid={testId}
        min={HABIT_STARTS_MIN}
        max={today}
        value={draft}
        onClick={(e) => {
          try {
            e.currentTarget.showPicker?.();
          } catch {
            // no picker here (an older browser, or a click a script made): a date can still be typed
          }
        }}
        onChange={(e) => {
          const day = e.target.value;
          setDraft(day);
          if (day !== value && day >= HABIT_STARTS_MIN && day <= today) onChange(day);
        }}
        onBlur={() => setDraft(value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
      />
    </span>
  );
}

export function Seg<T extends string>({ value, options, onChange, label, testId }: {
  value: T;
  options: readonly (readonly [T, string])[];
  onChange: (v: T) => void;
  label: string;
  /** `${testId}-${option}` on each button. */
  testId?: string;
}) {
  return (
    <div className="px-seg px-seg--sm" role="radiogroup" aria-label={label}>
      {options.map(([v, text]) => (
        <button
          key={v}
          type="button"
          role="radio"
          aria-checked={v === value}
          className={`px-seg-btn${v === value ? ' px-seg-btn--on' : ''}`}
          data-testid={testId ? `${testId}-${v}` : undefined}
          onClick={() => onChange(v)}
        >
          {text}
        </button>
      ))}
    </div>
  );
}

/**
 * A number with − and + either side. Typing commits on blur or Enter (a value
 * below `min`, or not a number, snaps back); the buttons commit at once.
 */
export function Stepper({ value, onChange, step = 1, min = 1, max, unit, label, decimals = 0, testId }: {
  value: number;
  onChange: (v: number) => void;
  step?: number;
  min?: number;
  max?: number;
  unit: string;
  label: string;
  /** Places kept when typing (0 = whole numbers). */
  decimals?: number;
  testId?: string;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const clamp = (v: number) => {
    const f = 10 ** decimals;
    const r = Math.round(v * f) / f;
    return Math.max(min, max !== undefined ? Math.min(max, r) : r);
  };
  const commit = () => {
    const v = Number(text.replace(',', '.'));
    if (text.trim() === '' || !Number.isFinite(v) || v < min) {
      setText(String(value));
      return;
    }
    const next = clamp(v);
    setText(String(next));
    if (next !== value) onChange(next);
  };
  return (
    <span className="px-hb-stp">
      <button type="button" aria-label={`Less ${label}`} disabled={value <= min} onClick={() => onChange(clamp(value - step))}>−</button>
      <input
        inputMode={decimals ? 'decimal' : 'numeric'}
        value={text}
        aria-label={label}
        data-testid={testId}
        onChange={(e) => setText(e.target.value.replace(/[^0-9.,]/g, ''))}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          }
        }}
      />
      <button type="button" aria-label={`More ${label}`} disabled={max !== undefined && value >= max} onClick={() => onChange(clamp(value + step))}>+</button>
      <span className="px-hb-stp-u">{unit}</span>
    </span>
  );
}

export function Chip({ pressed, onClick, children, testId, title, disabled }: {
  pressed?: boolean;
  onClick: () => void;
  children: ReactNode;
  testId?: string;
  title?: string;
  disabled?: boolean;
}) {
  return (
    <button type="button" className="px-hb-chip" aria-pressed={pressed} data-testid={testId} title={title} disabled={disabled} onClick={onClick}>
      {children}
    </button>
  );
}

export function Row({ label, children, note }: { label?: string; children?: ReactNode; note?: ReactNode }) {
  return (
    <div className="px-hb-row">
      <span className="px-hb-row-l">{label}</span>
      <div className="px-hb-row-c">
        {children}
        {note && <span className="px-hb-note">{note}</span>}
      </div>
    </div>
  );
}
