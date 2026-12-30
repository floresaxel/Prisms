/**
 * Cross-client display formatters that both web and mobile must agree on.
 *
 * `projectTone` lives here (and not in an app) because the colour a project's
 * dot gets is part of the shared reading of a plan: the same project must tint
 * the same on the web board, in the mobile itinerary, and in the day map
 * (MOBILE_TODAY_PLAN D7). Pure — no React, no platform colours; each client
 * maps the tone name onto its own palette (CSS `--px-*` on web, `theme.*` on
 * mobile).
 */

/** Stable per-project accent (the mock tints each project) derived from its id. */
const DOT_TONES = ['teal', 'blue', 'amber', 'green'] as const;
export type DotTone = (typeof DOT_TONES)[number];

export function projectTone(projectId: string | null): DotTone {
  if (!projectId) return 'blue';
  let h = 0;
  for (let i = 0; i < projectId.length; i++) h = (h * 31 + projectId.charCodeAt(i)) >>> 0;
  return DOT_TONES[h % DOT_TONES.length]!;
}

/**
 * The heading shown for a day's note. A stored `title` wins; otherwise the
 * default names the day, which is what the panel showed before titles existed.
 *
 * The default is DERIVED, never stored: an untitled note keeps `title = ''`, so
 * it cannot freeze a stale literal, and the date remains the note's identity no
 * matter what it is renamed to.
 */
export function journalTitleOf(title: string | null | undefined, date: string): string {
  const t = (title ?? '').trim();
  return t.length > 0 ? t : `Note · ${date}`;
}

/**
 * Is this note empty — i.e. should no row exist for it? Markdown whitespace and
 * a lone bullet/heading marker left behind by an editor still count as empty, so
 * clearing a note in a WYSIWYG really does remove it.
 */
/** Zero-width joiners/spaces + BOM a WYSIWYG leaves behind when you clear it.
 *  Built from an escaped string so no invisible character sits in this source. */
const ZERO_WIDTH = new RegExp('[\\u200B-\\u200D\\uFEFF]', 'g');
/** A line holding nothing but a list bullet, quote caret or heading hash. */
const MARKER_ONLY_LINE = /^[ \t>#*+-]+$/gm;

export function isJournalContentEmpty(content: string | null | undefined): boolean {
  return (content ?? '').replace(ZERO_WIDTH, '').replace(MARKER_ONLY_LINE, '').trim().length === 0;
}

// a vision's colour and horizon live in @prisms/core (attributes/vision.ts)
export {
  firstFreeVisionColor,
  formatHorizon,
  HORIZON_MAX,
  HORIZON_MIN,
  HORIZON_PRESETS,
  HORIZON_UNITS,
  isHorizonAmount,
  PERSONAL_VISION_HEX,
  readVisionHorizon,
  VISION_COLORS,
  VISION_PALETTE,
  visionColorOf,
  visionHex,
  type HorizonUnit,
  type VisionColor,
  type VisionHorizon,
} from '@prisms/core';
