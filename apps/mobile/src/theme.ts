/**
 * The app's look, in one place. The colours are the web's (`--px-*` in
 * packages/ui/src/theme.css), so phone and browser read as one product; the
 * sizes are a phone's: nothing you press is smaller than 44 dp, body text is 16.
 */
import { Platform, StyleSheet, type TextStyle, type ViewStyle } from 'react-native';

import type { DotTone } from '@prisms/ui';

import { FONT_FILES, nameInside } from './fonts';

export const C = {
  /** Brand ink: text, and the few controls that must be found first. */
  ink: '#0e1726',
  dim: '#5b6678',
  /** Third-level text: metadata, hour labels. */
  faint: '#8a94a6',
  bg: '#f4f5f7',
  surface: '#ffffff',
  /** A quiet fill: chips, tracks, fields. */
  fill: '#e9ebf0',
  fillSoft: '#eff1f5',
  border: '#e1e5ec',
  border2: '#d5dae3',
  /** The strongest gray line; an off switch. */
  focus: '#c5cbd6',
  accent: '#2459e6',
  accentPress: '#1a45b8',
  /** The door: "now", a running timer. */
  door: '#2f6bff',
  blueBg: '#eef3ff',
  blueBrd: '#c9d8ff',
  teal: '#0d9488',
  tealBg: '#e3f5f2',
  amber: '#d97706',
  amberBg: '#fdf1dd',
  amberBrd: '#f2d8a4',
  gold: '#eb9a00',
  green: '#16a34a',
  greenBg: '#e7f6ec',
  greenBrd: '#bfe5cb',
  red: '#dc2626',
  redBg: '#fdecec',
  redBrd: '#f5c6c6',
  sky: '#0369a1',
  slate: '#475569',
  slateBg: '#edf0f4',
  white: '#ffffff',
  scrim: 'rgba(14,23,38,0.32)',
} as const;

/** The embedded fonts (app.json). A family per weight: never set `fontWeight` next to these. */
export const F: Readonly<Record<keyof typeof FONT_FILES, string>> =
  Platform.OS === 'ios' ? (Object.fromEntries(Object.entries(FONT_FILES).map(([k, file]) => [k, nameInside(file)])) as Record<keyof typeof FONT_FILES, string>) : FONT_FILES;

const base: TextStyle = { color: C.ink, includeFontPadding: false };

export const T = StyleSheet.create({
  /** A screen's name. */
  title: { ...base, fontFamily: F.display, fontSize: 29, lineHeight: 36, letterSpacing: -0.4 },
  /** A sheet's or a detail page's name. */
  h1: { ...base, fontFamily: F.display, fontSize: 23, lineHeight: 29, letterSpacing: -0.2 },
  h2: { ...base, fontFamily: F.display, fontSize: 18, lineHeight: 24 },
  /** The small line that heads a group of rows. */
  section: { ...base, fontFamily: F.semi, fontSize: 13.5, lineHeight: 18, color: C.dim },
  body: { ...base, fontFamily: F.text, fontSize: 16, lineHeight: 22 },
  bodyMedium: { ...base, fontFamily: F.medium, fontSize: 16, lineHeight: 21.5 },
  bodySemi: { ...base, fontFamily: F.semi, fontSize: 16, lineHeight: 21.5 },
  small: { ...base, fontFamily: F.text, fontSize: 13.5, lineHeight: 18.5, color: C.dim },
  smallMedium: { ...base, fontFamily: F.medium, fontSize: 13.5, lineHeight: 18.5, color: C.dim },
  tiny: { ...base, fontFamily: F.medium, fontSize: 11.5, lineHeight: 15, color: C.faint },
  mono: { ...base, fontFamily: F.mono, fontSize: 13, lineHeight: 18, color: C.dim },
  number: { ...base, fontFamily: F.display, fontSize: 26, lineHeight: 31, letterSpacing: -0.3 },
});

export const R = { sm: 10, md: 14, lg: 20, xl: 28, pill: 999 } as const;

/** A screen's side margin. */
export const GUTTER = 20;
/** The smallest thing a thumb should have to hit. */
export const HIT = 44;

/** Shadows the way the web draws them: soft, and never black. */
export const SHADOW: Record<'card' | 'float' | 'sheet', ViewStyle> = {
  card: { boxShadow: '0px 1px 2px rgba(16,24,40,0.05), 0px 1px 6px rgba(16,24,40,0.04)' },
  float: { boxShadow: '0px 1px 2px rgba(16,24,40,0.06), 0px 8px 26px rgba(16,24,40,0.13)' },
  sheet: { boxShadow: '0px -6px 40px rgba(16,24,40,0.16)' },
};

/** `projectTone` (shared with the web) for the few marks with no vision to take a colour from. */
export const TONE: Record<DotTone, string> = { teal: C.teal, blue: C.accent, amber: C.amber, green: C.green };

/** Shared code hands colours over as the web names them; this is the one it uses. */
export const hexOf = (color: string | null | undefined, fallback: string = C.accent): string => {
  if (!color) return fallback;
  return color.startsWith('var(') ? C.accent : color;
};
