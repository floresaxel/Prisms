/**
 * The small marks of Habits & Skills: the pentagon check (its outline thickens
 * as the period fills, solid with a tick once it is met), a skill's level
 * pentagon, the streak flame, a kind tag, the trend sparkline, a delta, a
 * progress bar and a skill's level ladder.
 *
 * Inline SVG, not a CSS clip-path: a non-rectangular clip-path gets its own
 * compositor layer, which scrolls out of step with the page.
 */
import { Ic } from '@prisms/ui';

import { PENTAGON_INRADIUS, pentagonRing } from './pentagon';
import type { HabitKind } from '../habit-board';

/** The band's width when the period has barely started (as a share of the inradius' units). */
const MIN_BAND = 0.17;
const VIEWBOX = '-1.06 -1.08 2.12 2.02';
const TICK = 'M-0.4 0.02 L-0.12 0.3 L0.42 -0.26';

export type PentState = number | 'none' | 'covered';

/**
 * A period's mark. A number is how far along it is (0…1, 1 = met); `'none'` is a
 * day before the habit existed (dashed); `'covered'` a day in a period that was
 * already met on another day (a light tint).
 */
export function HabitPent({ state, size = 18, hex = 'var(--px-accent)', today = false }: { state: PentState; size?: number; hex?: string; today?: boolean }) {
  let body;
  if (state === 'none') {
    body = <path d={pentagonRing(0.9)} fill="none" stroke="var(--px-border-2)" strokeWidth={0.12} strokeDasharray="0.22 0.18" strokeLinejoin="round" />;
  } else if (state === 'covered') {
    body = <path d={pentagonRing(0.92)} fill={`color-mix(in srgb, ${hex} 14%, #fff)`} stroke={`color-mix(in srgb, ${hex} 32%, #fff)`} strokeWidth={0.14} strokeLinejoin="round" />;
  } else if (state >= 1) {
    body = (
      <>
        <path d={pentagonRing(1)} fill={hex} />
        <path d={TICK} fill="none" stroke="#fff" strokeWidth={0.2} strokeLinecap="round" strokeLinejoin="round" />
      </>
    );
  } else if (state > 0) {
    const line = MIN_BAND + (PENTAGON_INRADIUS - MIN_BAND) * state;
    const inner = (PENTAGON_INRADIUS - line) / PENTAGON_INRADIUS;
    body = <path d={pentagonRing(1) + pentagonRing(inner)} fill={hex} fillRule="evenodd" />;
  } else {
    body = <path d={pentagonRing(0.92)} fill="var(--px-surface)" stroke={today ? 'var(--px-faint)' : '#c3cad6'} strokeWidth={0.15} strokeLinejoin="round" />;
  }
  return (
    <svg className="px-hb-pent" width={(size * 1.051).toFixed(2)} height={size} viewBox={VIEWBOX} aria-hidden="true">
      {body}
    </svg>
  );
}

/** A skill's level: the amber pentagon fills toward the next level, its number inside. */
export function LevelMark({ level, frac, size = 28, title }: { level: number; frac: number; size?: number; title?: string }) {
  const f = Math.max(0.04, Math.min(0.97, frac));
  return (
    <span className="px-hb-lvl" title={title} style={{ width: size * 1.051, height: size }}>
      <HabitPent state={f} size={size} hex="#eb9a00" />
      <b style={{ color: f > 0.55 ? '#fff' : 'var(--px-amber)', fontSize: Math.round(size * 0.42) }}>{level}</b>
    </span>
  );
}

export function Flame({ n, big = false, testId }: { n: number; big?: boolean; testId?: string }) {
  return (
    <span className={`px-hb-flame${n ? '' : ' px-hb-flame--cold'}${big ? ' px-hb-flame--big' : ''}`} title={n ? `${n} in a row` : 'No streak'} data-testid={testId}>
      <Ic name="flame" />
      {n}
    </span>
  );
}

export const KIND_LABEL: Record<HabitKind, string> = { habit: 'Habit', time: 'Time goal', skill: 'Skill' };

export function KindTag({ kind }: { kind: HabitKind }) {
  return <span className={`px-hb-ktag px-hb-ktag--${kind}`}>{KIND_LABEL[kind]}</span>;
}

/** 0…1 values, left to right; the area under the line is tinted. */
export function Sparkline({ values, width = 160, height = 34 }: { values: readonly number[]; width?: number; height?: number }) {
  const vals = values.length >= 2 ? values : [values[0] ?? 0, values[0] ?? 0];
  const x = (i: number) => (i / (vals.length - 1)) * width;
  const y = (v: number) => height - 3 - Math.max(0, Math.min(1, v)) * (height - 6);
  const line = vals.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join('');
  return (
    <svg className="px-hb-spark" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden="true">
      <path className="px-hb-spark-a" d={`${line}L${width} ${height}L0 ${height}Z`} />
      <path className="px-hb-spark-l" d={line} />
    </svg>
  );
}

/** Now against the period before: points for a rate, percent for an amount. */
export function Delta({ now, prev, unit = 'pts', testId }: { now: number | null; prev: number | null; unit?: 'pts' | '%'; testId?: string }) {
  if (now === null || prev === null) return null;
  if (unit === '%' && prev <= 0) return null;
  const d = unit === 'pts' ? Math.round((now - prev) * 100) : Math.round(((now - prev) / prev) * 100);
  const dir = d > 0 ? 'up' : d < 0 ? 'down' : 'flat';
  // past tripling, a percent stops reading well: say how many times as much
  const text = unit === '%' && now >= prev * 3 ? `${Math.round(now / prev)}×` : `${d > 0 ? '+' : ''}${d}${unit === 'pts' ? ' pts' : '%'}`;
  return (
    <span className={`px-hb-delta px-hb-delta--${dir}`} title="Against the same stretch just before" data-testid={testId}>
      {text}
    </span>
  );
}

export function Bar({ fill, ok = false }: { fill: number; ok?: boolean }) {
  return (
    <div className={`px-hb-bar${ok ? ' px-hb-bar--ok' : ''}`}>
      <i style={{ width: `${(Math.max(0, Math.min(1, fill)) * 100).toFixed(1)}%` }} />
    </div>
  );
}

/** A skill's levels as steps: each fills with the hours between it and the one before. */
export function Ladder({ levels, hours }: { levels: readonly number[]; hours: number }) {
  const reached = levels.filter((t) => hours >= t).length;
  return (
    <div className="px-hb-lad">
      {levels.map((t, i) => {
        const prev = i ? levels[i - 1]! : 0;
        const f = t > prev ? Math.max(0, Math.min(1, (hours - prev) / (t - prev))) : hours >= t ? 1 : 0;
        return (
          <div key={`${i}-${t}`} className={`px-hb-lad-s${i < reached ? ' px-hb-lad-s--on' : i === reached ? ' px-hb-lad-s--cur' : ''}`}>
            <Bar fill={f} />
            <span>
              L{i + 1} · {t}h
            </span>
          </div>
        );
      })}
    </div>
  );
}
