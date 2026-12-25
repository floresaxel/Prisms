/**
 * A QR code for one short address, as SVG: enough of ISO/IEC 18004 for that
 * (byte mode, error correction M, versions 1 to 6, up to 106 characters), so the
 * phone page needs no package and no outside service.
 */

/** Per version: [error-correction bytes per block, blocks, data bytes per block]. */
const VERSIONS = [
  [10, 1, 16],
  [16, 1, 28],
  [26, 1, 44],
  [18, 2, 32],
  [24, 2, 43],
  [16, 4, 27],
];

// arithmetic in GF(256), generator 2, over x^8 + x^4 + x^3 + x^2 + 1
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
}
const mul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

/** Reed–Solomon remainder of `data`: its error-correction bytes. */
function correction(data, count) {
  let gen = [1];
  for (let i = 0; i < count; i++) {
    const next = new Array(gen.length + 1).fill(0);
    gen.forEach((g, j) => {
      next[j] ^= g;
      next[j + 1] ^= mul(g, EXP[i]);
    });
    gen = next;
  }
  const rest = new Array(count).fill(0);
  for (const byte of data) {
    const lead = byte ^ rest.shift();
    rest.push(0);
    for (let j = 0; j < count; j++) rest[j] ^= mul(gen[j + 1], lead);
  }
  return rest;
}

/** The code as rows of booleans (true = dark), without the quiet border. */
export function qrMatrix(text) {
  const bytes = [...new TextEncoder().encode(text)];
  const at = VERSIONS.findIndex(([, blocks, per]) => bytes.length <= blocks * per - 2);
  if (at < 0) throw new Error('too long for this QR code');
  const version = at + 1;
  const [ec, blocks, per] = VERSIONS[at];

  // mode (4 bits), length (8), the text, up to 4 zero bits, then filler
  const bits = [];
  const put = (value, n) => {
    for (let i = n - 1; i >= 0; i--) bits.push((value >> i) & 1);
  };
  put(0b0100, 4);
  put(bytes.length, 8);
  for (const b of bytes) put(b, 8);
  put(0, 4);
  const data = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join('').padEnd(8, '0'), 2));
  for (let i = 0; data.length < blocks * per; i++) data.push(i % 2 === 0 ? 0xec : 0x11);

  // blocks, woven together so one smudge costs each of them a little
  const parts = Array.from({ length: blocks }, (_, i) => data.slice(i * per, (i + 1) * per));
  const checks = parts.map((p) => correction(p, ec));
  const stream = [];
  for (let i = 0; i < per; i++) for (const p of parts) stream.push(p[i]);
  for (let i = 0; i < ec; i++) for (const c of checks) stream.push(c[i]);

  const size = 17 + 4 * version;
  const dark = Array.from({ length: size }, () => new Array(size).fill(false));
  const fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (r, c, on) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    dark[r][c] = on;
    fixed[r][c] = true;
  };
  const ringed = (r0, c0, radius) => {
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

  // error correction M with mask 0 is always these fifteen bits
  const format = 0x5412;
  const bit = (i) => ((format >> i) & 1) === 1;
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
        if (fixed[r][c]) continue;
        const on = i < stream.length * 8 && ((stream[i >> 3] >> (7 - (i & 7))) & 1) === 1;
        dark[r][c] = on !== ((r + c) % 2 === 0);
        i++;
      }
    }
  }
  return dark;
}

export function qrSvg(text) {
  const rows = qrMatrix(text);
  const path = rows.map((row, r) => row.map((on, c) => (on ? `M${c} ${r}h1v1h-1z` : '')).join('')).join('');
  // four light modules all round: a scanner needs the border
  return `<svg viewBox="-4 -4 ${rows.length + 8} ${rows.length + 8}" shape-rendering="crispEdges" role="img" aria-label="QR code"><path fill="#0e1726" d="${path}"/></svg>`;
}
