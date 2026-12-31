/** A QR code that looks right and does not scan helps nobody, so it is read back here, the way a scanner would. */
import { describe, expect, it } from 'vitest';

import { qrMatrix, qrPath, type QrLevel } from '../src/model/qr';

/** From the standard's tables, not from the code: [data codewords per block, check codewords per block, blocks]. */
const TABLE: Record<QrLevel, [number, number, number][]> = {
  L: [[19, 7, 1], [34, 10, 1], [55, 15, 1], [80, 20, 1], [108, 26, 1], [68, 18, 2]],
  M: [[16, 10, 1], [28, 16, 1], [44, 26, 1], [32, 18, 2], [43, 24, 2], [27, 16, 4]],
};
const times = (a: number, b: number): number => {
  let out = 0;
  for (let i = 0; i < 8; i++) {
    if ((b >> i) & 1) out ^= a << i;
  }
  for (let i = 14; i >= 8; i--) if ((out >> i) & 1) out ^= 0x11d << (i - 8);
  return out;
};

function scan(m: boolean[][]): { text: string; level: QrLevel } {
  const size = m.length;
  const version = (size - 17) / 4;
  // the format bits next to the top left eye, most significant first
  const spots: [number, number][] = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
  const format = spots.reduce((v, [r, c]) => (v << 1) | Number(m[r]![c]), 0) ^ 0b101010000010010;
  let rest = format;
  for (let i = 14; i >= 10; i--) if ((rest >> i) & 1) rest ^= 0b10100110111 << (i - 10);
  expect(rest, 'the format bits hold together').toBe(0);
  const level = ({ 1: 'L', 0: 'M' } as Record<number, QrLevel>)[format >> 13]!;
  expect((format >> 10) & 7, 'the mask').toBe(0);

  const eye = (r: number, c: number) => (r < 9 && (c < 9 || c >= size - 8)) || (r >= size - 8 && c < 9);
  const small = (r: number, c: number) => version > 1 && Math.abs(r - (size - 7)) <= 2 && Math.abs(c - (size - 7)) <= 2;
  const bits: number[] = [];
  let up = true;
  for (let right = size - 1; right > 0; right -= 2, up = !up) {
    if (right === 6) right--;
    for (let v = 0; v < size; v++) {
      const r = up ? size - 1 - v : v;
      for (const c of [right, right - 1]) if (!eye(r, c) && !small(r, c) && r !== 6 && c !== 6) bits.push(Number(m[r]![c] !== ((r + c) % 2 === 0)));
    }
  }
  const words = Array.from({ length: bits.length >> 3 }, (_, i) => parseInt(bits.slice(i * 8, i * 8 + 8).join(''), 2));
  const [per, ec, blocks] = TABLE[level][version - 1]!;
  expect(words.length).toBe((per + ec) * blocks);
  const data: number[] = [];
  for (let b = 0; b < blocks; b++) {
    const block = [...Array.from({ length: per }, (_, i) => words[i * blocks + b]!), ...Array.from({ length: ec }, (_, i) => words[(per + i) * blocks + b]!)];
    // the check words fit when the whole block, as a polynomial, is zero at 2^0 … 2^(ec-1)
    for (let i = 0, x = 1; i < ec; i++, x = times(x, 2)) expect(block.reduce((sum, w) => times(sum, x) ^ w, 0), `block ${b}, check ${i}`).toBe(0);
    data.push(...block.slice(0, per));
  }
  const stream = data.map((w) => w.toString(2).padStart(8, '0')).join('');
  expect(stream.slice(0, 4), 'byte mode').toBe('0100');
  const length = parseInt(stream.slice(4, 12), 2);
  const bytes = Array.from({ length }, (_, i) => parseInt(stream.slice(12 + i * 8, 20 + i * 8), 2));
  return { text: new TextDecoder().decode(new Uint8Array(bytes)), level };
}

describe('a QR code', () => {
  it.each(['L', 'M'] as const)('reads back at level %s, whatever version it takes', (level) => {
    for (const [i, [per, , blocks]] of TABLE[level].entries()) {
      const most = per * blocks - 2;
      const m = qrMatrix('x'.repeat(most), level)!;
      expect(m).toHaveLength(17 + 4 * (i + 1));
      expect(scan(m)).toEqual({ text: 'x'.repeat(most), level });
    }
  });

  it('holds what it is for', () => {
    for (const text of ['https://192.168.20.57:8787/phone', 'otpauth://totp/Prisms:nora.berg@example.com?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXPJBSW&issuer=Prisms', 'Größe']) {
      expect(scan(qrMatrix(text, 'L')!).text).toBe(text);
    }
  });

  it('says when a text is too long for one', () => {
    expect(qrMatrix('x'.repeat(134), 'L')).not.toBeNull();
    expect(qrMatrix('x'.repeat(135), 'L')).toBeNull();
    expect(qrMatrix('x'.repeat(107))).toBeNull();
  });

  it('is drawn module by module', () => {
    const m = qrMatrix('a')!;
    expect(qrPath(m).match(/M/g)).toHaveLength(m.flat().filter(Boolean).length);
  });
});
