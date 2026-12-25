/**
 * The pentagons: the brand mark, and the marks that say what something is and
 * how far along it is. Their geometry is the web's (packages/ui/src/model), so a
 * project that is 40 % done has the same line on both screens.
 */
import { memo, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Defs, LinearGradient, Path, Polygon, Stop } from 'react-native-svg';

import { markStroke, PERSONAL_VISION_HEX } from '@prisms/ui';
import { PENTAGON_HEIGHT, PENTAGON_INRADIUS, PENTAGON_WIDTH, pentagonRing, roundedPentagonPath } from '@prisms/ui/model/pentagon';
import { pentagonPath } from '@prisms/ui/model/project-mark';
import { VISION_MARKS, type PentagonCount } from '@prisms/ui/model/vision-mark';

import { mix } from '../color';
import { C, F } from '../theme';

// ── the brand mark (packages/ui/src/components/Mark.tsx) ────────────────────

function doorAt(s: number, drop = 0): string {
  const f = (n: number) => Math.round(n * 10) / 10;
  return [
    [100, 170 - 152 * s],
    [100 + 79.9 * s, 170 - 94 * s],
    [100 + 49.4 * s, 170],
    [100 - 49.4 * s, 170],
    [100 - 79.9 * s, 170 - 94 * s],
  ]
    .map(([x, y]) => `${f(x!)},${f(y! + drop)}`)
    .join(' ');
}

const MARKS = {
  full: { frames: [1, 0.74, 0.48], door: 0.22, weight: 1 },
  simple: { frames: [1, 0.6], door: 0.3, weight: 1.1 },
  single: { frames: [1], door: 0.48, weight: 1.26 },
} as const;

export const Mark = memo(function Mark({
  size = 24,
  form = 'simple',
  line = C.ink,
  door = C.door,
}: {
  size?: number;
  form?: keyof typeof MARKS;
  line?: string;
  door?: string;
}) {
  const { frames, door: s, weight } = MARKS[form];
  const w = markStroke(size) * weight;
  return (
    <Svg width={size} height={size} viewBox="6 0 188 188">
      {frames.map((f) => (
        <Polygon key={f} points={doorAt(f)} fill="none" stroke={line} strokeWidth={w} strokeLinejoin="round" />
      ))}
      <Polygon points={doorAt(s)} fill={door} stroke={door} strokeWidth={w} strokeLinejoin="round" />
    </Svg>
  );
});

// ── visions and projects ─────────────────────────────────────────────────────

/**
 * A vision as the door it is on the roadmap: the more of the work under it is
 * done, the wider it stands open. With `beam`, its light falls towards you.
 */
export const Door = memo(function Door({ hex, percent, width, beam = false }: { hex: string; percent: number; width: number; beam?: boolean }) {
  const s = 0.24 + 0.72 * Math.min(1, Math.max(0, percent / 100));
  const half = 49.4 * s;
  // drawn on a 172-wide field; the line keeps its weight whatever the size
  const line = Math.max(1.6, Math.min(2.4, width / 50)) * (172 / width);
  return (
    <Svg width={width} height={(width * (beam ? 246 : 158)) / 172} viewBox={beam ? '14 14 172 246' : '14 14 172 158'}>
      {beam && (
        <Defs>
          <LinearGradient id="beam" x1="0" y1="0" x2="0" y2="1">
            <Stop offset="0" stopColor={hex} stopOpacity={0.36} />
            <Stop offset="1" stopColor={hex} stopOpacity={0} />
          </LinearGradient>
        </Defs>
      )}
      {beam && <Polygon points={`${100 - half},170 ${100 + half},170 ${100 + half + 24},258 ${100 - half - 24},258`} fill="url(#beam)" />}
      <Polygon points={doorAt(0.985)} fill={mix(hex, 0.08)} stroke={hex} strokeWidth={line} strokeLinejoin="round" />
      <Polygon points={doorAt(s)} fill={hex} stroke={hex} strokeWidth={line} strokeLinejoin="round" />
    </Svg>
  );
});

/** A vision: nested pentagons in its colour (one, in gray, for Personal). */
export const VisionMark = memo(function VisionMark({ hex, pentagons: count = 2, scale = 1 }: { hex: string; pentagons?: PentagonCount; scale?: number }) {
  const mark = VISION_MARKS[hex === PERSONAL_VISION_HEX ? 1 : count];
  return (
    <Svg width={mark.width * scale} height={mark.height * scale} viewBox={mark.viewBox}>
      {mark.rings.map((d) => (
        <Path key={d} d={d} fill={hex} fillRule="evenodd" />
      ))}
      <Path d={mark.solid} fill={hex} />
    </Svg>
  );
});

const PROJECT_BOX = `${-PENTAGON_WIDTH / 2} -1 ${PENTAGON_WIDTH} ${PENTAGON_HEIGHT}`;

/** A project: an outline in its vision's colour whose line thickens as it gets done. */
export const ProjectMark = memo(function ProjectMark({ hex, percent, size = 12 }: { hex: string; percent: number; size?: number }) {
  return (
    <Svg width={(size * PENTAGON_WIDTH) / PENTAGON_HEIGHT} height={size} viewBox={PROJECT_BOX}>
      <Path d={pentagonPath(percent)} fill={hex} fillRule="evenodd" />
    </Svg>
  );
});

// ── the check pentagon ───────────────────────────────────────────────────────

const PENT_BOX = '-1.1 -1.12 2.2 2.1';
export const PENT_RATIO = 2.2 / 2.1;
const TICK = 'M-0.4 0.02 L-0.12 0.3 L0.42 -0.26';
const ROUND = roundedPentagonPath(0.96, 0.16);

export type PentState = number | 'none' | 'covered';

/**
 * What you press to say something is done. Empty, then filling from the middle
 * as the work gets done (0…1), then solid with a tick. `'none'` is a day that
 * does not count (dashed); `'covered'` a day of a period already met.
 */
export const Pent = memo(function Pent({
  state,
  hex = C.accent,
  size = 26,
  quiet = false,
  children,
}: {
  state: PentState;
  hex?: string;
  size?: number;
  /** An empty one in gray instead of its colour (a past day nothing happened on). */
  quiet?: boolean;
  children?: ReactNode;
}) {
  // the outline stays near 1.7 px whatever the size
  const w = Math.max(0.07, Math.min(0.17, (1.7 * 2.1) / size));
  let body: ReactNode;
  if (state === 'none') {
    body = <Path d={ROUND} fill="none" stroke={C.border2} strokeWidth={w} strokeDasharray="0.22 0.2" strokeLinejoin="round" />;
  } else if (state === 'covered') {
    body = <Path d={ROUND} fill={mix(hex, 0.14)} stroke={mix(hex, 0.34)} strokeWidth={w} strokeLinejoin="round" />;
  } else if (state >= 1) {
    body = (
      <>
        <Path d={ROUND} fill={hex} stroke={hex} strokeWidth={w} strokeLinejoin="round" />
        {children === undefined && <Path d={TICK} fill="none" stroke="#fff" strokeWidth={0.19} strokeLinecap="round" strokeLinejoin="round" />}
      </>
    );
  } else {
    const part = Math.max(0, state);
    body = (
      <>
        <Path d={ROUND} fill={C.surface} stroke={quiet && part === 0 ? C.border2 : hex} strokeWidth={w} strokeLinejoin="round" />
        {part > 0 && <Path d={pentagonRing(0.3 + 0.5 * part)} fill={hex} />}
      </>
    );
  }
  return (
    <View style={{ width: size * PENT_RATIO, height: size }}>
      <Svg width={size * PENT_RATIO} height={size} viewBox={PENT_BOX}>
        {body}
      </Svg>
      {children !== undefined && <View style={[StyleSheet.absoluteFill, s.centre]}>{children}</View>}
    </View>
  );
});

/** The band form of the same mark: the outline thickens inward (0…1). For small, dense strips. */
export const BandPent = memo(function BandPent({ state, hex = C.accent, size = 18, today = false }: { state: PentState; hex?: string; size?: number; today?: boolean }) {
  let body: ReactNode;
  if (state === 'none') {
    body = <Path d={pentagonRing(0.9)} fill="none" stroke={C.border2} strokeWidth={0.12} strokeDasharray="0.22 0.18" strokeLinejoin="round" />;
  } else if (state === 'covered') {
    body = <Path d={pentagonRing(0.92)} fill={mix(hex, 0.14)} stroke={mix(hex, 0.32)} strokeWidth={0.14} strokeLinejoin="round" />;
  } else if (state >= 1) {
    body = (
      <>
        <Path d={pentagonRing(1)} fill={hex} />
        <Path d={TICK} fill="none" stroke="#fff" strokeWidth={0.2} strokeLinecap="round" strokeLinejoin="round" />
      </>
    );
  } else if (state > 0) {
    const line = 0.17 + (PENTAGON_INRADIUS - 0.17) * state;
    body = <Path d={pentagonRing(1) + pentagonRing((PENTAGON_INRADIUS - line) / PENTAGON_INRADIUS)} fill={hex} fillRule="evenodd" />;
  } else {
    body = <Path d={pentagonRing(0.92)} fill={C.surface} stroke={today ? C.faint : '#c3cad6'} strokeWidth={0.15} strokeLinejoin="round" />;
  }
  return (
    <Svg width={size * 1.051} height={size} viewBox="-1.06 -1.08 2.12 2.02">
      {body}
    </Svg>
  );
});

/** A skill's level: the amber pentagon's line thickens toward the next one, and always leaves room for the number inside. */
export function LevelMark({ level, frac, size = 30 }: { level: number; frac: number; size?: number }) {
  const f = 0.05 + 0.47 * Math.max(0, Math.min(1, frac));
  return (
    <View style={{ width: size * 1.051, height: size }}>
      <BandPent state={f} size={size} hex={C.gold} />
      <View style={[StyleSheet.absoluteFill, s.centre]}>
        <Text style={{ fontFamily: F.bold, fontSize: Math.round(size * 0.42), color: C.amber, includeFontPadding: false }}>{level}</Text>
      </View>
    </View>
  );
}

/** An outcome: fills from the middle as its projects finish; green once true, dashed when nothing delivers it. */
export function OutcomeMark({ frac, warn = false, size = 15 }: { frac: number; warn?: boolean; size?: number }) {
  const done = frac >= 1;
  const colour = done ? C.green : warn ? C.amber : C.accent;
  return (
    <Svg width={size * 1.051} height={size} viewBox="-1.06 -1.1 2.12 2.04">
      <Path
        d={pentagonRing(0.92)}
        fill={done ? C.green : 'none'}
        stroke={colour}
        strokeWidth={0.16}
        strokeLinejoin="round"
        strokeDasharray={warn && !done ? '0.3 0.22' : undefined}
      />
      {done && <Path d={TICK} fill="none" stroke="#fff" strokeWidth={0.2} strokeLinecap="round" strokeLinejoin="round" />}
      {!done && frac > 0 && <Path d={pentagonRing(0.92 * Math.max(0.3, frac))} fill={colour} />}
    </Svg>
  );
}

const s = StyleSheet.create({ centre: { alignItems: 'center', justifyContent: 'center' } });
