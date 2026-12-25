/**
 * Colour maths for the RN styles (pure — unit-tested, no react-native import).
 *
 * The web says `color-mix(in srgb, X 14%, #fff)` and lets the browser work it
 * out; here `mix` does. `withAlpha` exists because a gradient has to fade a
 * colour to *its own* zero-alpha form: fading to the literal `'transparent'`
 * fades through black on Android, which shows as a grey smear (T0/D8).
 */

/** `#rgb` / `#rrggbb` / `rgba(...)` → the same colour at `alpha` (0..1). */
export function withAlpha(color: string, alpha: number): string {
  const a = Math.min(1, Math.max(0, alpha));
  const rgb = toRgb(color);
  if (rgb === null) return color;
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${a})`;
}

/** `amount` (0..1) of `color` over `onto` (white by default): the web's `color-mix`. */
export function mix(color: string, amount: number, onto = '#ffffff'): string {
  const top = toRgb(color);
  const under = toRgb(onto);
  if (top === null || under === null) return color;
  const t = Math.min(1, Math.max(0, amount));
  const at = (i: 0 | 1 | 2) =>
    Math.round(top[i] * t + under[i] * (1 - t))
      .toString(16)
      .padStart(2, '0');
  return `#${at(0)}${at(1)}${at(2)}`;
}

/** Perceived lightness, 0 (black) to 1 (white). */
export function luminance(color: string): number {
  const rgb = toRgb(color);
  if (rgb === null) return 0;
  const [r, g, b] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The colour, darkened until it is readable as text on white (4.5:1). */
export function readable(color: string): string {
  let c = color;
  for (let i = 0; i < 12 && 1.05 / (luminance(c) + 0.05) < 4.5; i++) c = mix(c, 0.9, '#0e1726');
  return c;
}

function toRgb(color: string): [number, number, number] | null {
  const hex = color.trim();
  if (hex.startsWith('#')) {
    const body = hex.slice(1);
    const full =
      body.length === 3 || body.length === 4
        ? body
            .slice(0, 3)
            .split('')
            .map((c) => c + c)
            .join('')
        : body.length === 6 || body.length === 8
          ? body.slice(0, 6)
          : null;
    if (full === null || !/^[0-9a-fA-F]{6}$/.test(full)) return null;
    return [parseInt(full.slice(0, 2), 16), parseInt(full.slice(2, 4), 16), parseInt(full.slice(4, 6), 16)];
  }
  const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/.exec(hex);
  if (m === null) return null;
  return [Math.round(Number(m[1])), Math.round(Number(m[2])), Math.round(Number(m[3]))];
}
