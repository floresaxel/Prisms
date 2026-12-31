/**
 * The code a computer goes by (pure): `K7QF-2M9X-RT4B`, made from its key.
 *
 * The first time a phone meets a computer it has nothing to know it by, and on a shared
 * Wi-Fi anyone can say they are it. So both show this, and the person looks whether the
 * two are the same. Sixty bits: too many to go on making keys until one fits. The computer
 * works out its own in scripts/phone-tls.mjs, and test/computer-code.test.ts holds the two
 * together.
 */

/** No I, L, O or U, which are easily taken for something else (Crockford's base 32). */
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** `id` is the computer's public key, base64 of DER. */
export async function computerCode(id: string): Promise<string> {
  const key = Uint8Array.from(atob(id), (c) => c.charCodeAt(0));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', key));
  let out = '';
  // five bits at a time, across the bytes
  for (let i = 0; i < 12; i += 1) {
    const at = i * 5;
    const two = (digest[at >> 3]! << 8) | digest[(at >> 3) + 1]!;
    out += LETTERS[(two >> (11 - (at & 7))) & 31];
    if (i % 4 === 3 && i < 11) out += '-';
  }
  return out;
}
