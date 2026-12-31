/**
 * A QR code for one line of text, as rows of dark and light: enough of ISO/IEC 18004 for
 * the two places that need one (byte mode, versions 1 to 6), so neither the phone page
 * nor the setup of two-step sign-in needs a package, or an outside service that would get
 * to see an address or a secret.
 *
 * Run by plain Node as well (scripts/phone-gateway.mjs), which only leaves the types out:
 * nothing here may need compiling, and nothing may be imported.
 */

/** M mends 15% of the code, for a screen across the room; L mends 7% and holds more. */
export type QrLevel = 'L' | 'M';

/** Per version: [error-correction bytes per block, blocks, data bytes per block]. */
const VERSIONS: Record<QrLevel, [number, number, number][]> = {
  L: [
    [7, 1, 19],
    [10, 1, 34],
    [15, 1, 55],
    [20, 1, 80],
    [26, 1, 108],
    [18, 2, 68],
  ],
  M: [
    [10, 1, 16],
    [16, 1, 28],
    [26, 1, 44],
    [18, 2, 32],
    [24, 2, 43],
    [16, 4, 27],
  ],
};
/** What the code says about itself, with mask 0: always these fifteen bits. */
const FORMAT: Record<QrLevel, number> = { L: 0x77c4, M: 0x5412 };

// arithmetic in GF(256), generator 2, over x^8 + x^4 + x^3 + x^2 + 1
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
}
const mul = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : EXP[LOG[a]! + LOG[b]!]!);

/** Reed–Solomon remainder of `data`: its error-correction bytes. */
function correction(data: number[], count: number): number[] {
  let gen = [1];
  for (let i = 0; i < count; i++) {
    const next = new Array<number>(gen.length + 1).fill(0);
    gen.forEach((g, j) => {
      next[j]! ^= g;
      next[j + 1]! ^= mul(g, EXP[i]!);
    });
    gen = next;
  }
  const rest = new Array<number>(count).fill(0);
  for (const byte of data) {
    const lead = byte ^ rest.shift()!;
    rest.push(0);
    for (let j = 0; j < count; j++) rest[j]! ^= mul(gen[j + 1]!, lead);
  }
  return rest;
}

/** The code (true = dark), without the light border a scanner needs. Null when the text is too long for one. */
export function qrMatrix(text: string, level: QrLevel = 'M'): boolean[][] | null {
  const bytes = [...new TextEncoder().encode(text)];
  const at = VERSIONS[level].findIndex(([, blocks, per]) => bytes.length <= blocks * per - 2);
  if (at < 0) return null;
  const version = at + 1;
  const [ec, blocks, per] = VERSIONS[level][at]!;

  // mode (4 bits), length (8), the text, up to 4 zero bits, then filler
  const bits: number[] = [];
  const put = (value: number, n: number) => {
    for (let i = n - 1; i >= 0; i--) bits.push((value >> i) & 1);
  };
  put(0b0100, 4);
  put(bytes.length, 8);
  for (const b of bytes) put(b, 8);
  put(0, 4);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join('').padEnd(8, '0'), 2));
  for (let i = 0; data.length < blocks * per; i++) data.push(i % 2 === 0 ? 0xec : 0x11);

  // blocks, woven together so one smudge costs each of them a little
  const parts = Array.from({ length: blocks }, (_, i) => data.slice(i * per, (i + 1) * per));
  const checks = parts.map((p) => correction(p, ec));
  const stream: number[] = [];
  for (let i = 0; i < per; i++) for (const p of parts) stream.push(p[i]!);
  for (let i = 0; i < ec; i++) for (const c of checks) stream.push(c[i]!);

  const size = 17 + 4 * version;
  const dark = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  const set = (r: number, c: number, on: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    dark[r]![c] = on;
    fixed[r]![c] = true;
  };
  const ringed = (r0: number, c0: number, radius: number) => {
    // a square eye: dark centre, light ring, dark ring (and, for corners, a light border)
    for (let r = -radius; r <= radius; r++) {
      for (let c = -radius; c <= radius; c++) {
        const d = Math.max(Math.abs(r), Math.abs(c));
        set(r0 + r, c0 + c, radius === 4 ? d !== 2 && d !== 4 : d !== 1);
      }
    }
  };
  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  ringed(3, 3, 4);
  ringed(3, size - 4, 4);
  ringed(size - 4, 3, 4);
  if (version > 1) ringed(size - 7, size - 7, 2);

  const bit = (i: number) => ((FORMAT[level] >> i) & 1) === 1;
  for (let i = 0; i < 6; i++) set(i, 8, bit(i));
  set(7, 8, bit(6));
  set(8, 8, bit(7));
  set(8, 7, bit(8));
  for (let i = 9; i < 15; i++) set(8, 14 - i, bit(i));
  for (let i = 0; i < 8; i++) set(8, size - 1 - i, bit(i));
  for (let i = 8; i < 15; i++) set(size - 15 + i, 8, bit(i));
  set(size - 8, 8, true);

  // the data runs up and down in columns two wide, from the bottom right
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    const up = ((right + 1) & 2) === 0;
    for (let v = 0; v < size; v++) {
      const r = up ? size - 1 - v : v;
      for (const c of [right, right - 1]) {
        if (fixed[r]![c]) continue;
        const on = i < stream.length * 8 && ((stream[i >> 3]! >> (7 - (i & 7))) & 1) === 1;
        dark[r]![c] = on !== ((r + c) % 2 === 0);
        i++;
      }
    }
  }
  return dark;
}

/** The dark parts as one SVG path, one unit to a module. */
export const qrPath = (rows: boolean[][]): string => rows.map((row, r) => row.map((on, c) => (on ? `M${c} ${r}h1v1h-1z` : '')).join('')).join('');
