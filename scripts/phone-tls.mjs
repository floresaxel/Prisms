/**
 * How a phone knows it is talking to this very computer, and nobody in between
 * (security audit V-09, V-10).
 *
 * The computer has a key of its own (~/.prisms/phone/identity.pem). Its certificate is
 * made from that key here, and signed by it: no authority vouches for it, and none has to.
 * The phone compares the key in the certificate with the one it was paired with, and the
 * TLS handshake proves that whoever answers holds the private half. Someone on the network
 * who passes the bytes along passes along something they cannot read or change.
 *
 * The first time, the phone does not know the key yet. Both sides then show a short code
 * made from it, and the person looks whether the two are the same.
 *
 * Node makes keys but no certificates, so the few structures of an X.509 certificate are
 * written out below (RFC 5280, DER).
 */
import { createHash, createPublicKey, sign, X509Certificate } from 'node:crypto';

// ── DER ──────────────────────────────────────────────────────────────────────

const tlv = (tag, ...parts) => {
  const body = Buffer.concat(parts);
  const n = body.length;
  const length = n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : [0x82, n >> 8, n & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
};
const seq = (...parts) => tlv(0x30, ...parts);
/** A positive number: a leading 1-bit would make it a negative one. */
const integer = (bytes) => tlv(0x02, bytes[0] >= 0x80 ? Buffer.concat([Buffer.from([0]), bytes]) : bytes);
const bits = (bytes) => tlv(0x03, Buffer.from([0]), bytes);
const oid = (hex) => tlv(0x06, Buffer.from(hex, 'hex'));
/** GeneralizedTime from 2050 on, UTCTime before, as the standard has it. */
const time = (ms) => {
  const text = new Date(ms).toISOString().replace(/[-:T]/g, '').slice(0, 14);
  return Number(text.slice(0, 4)) >= 2050 ? tlv(0x18, Buffer.from(`${text}Z`)) : tlv(0x17, Buffer.from(`${text.slice(2)}Z`));
};

const ECDSA_SHA256 = seq(oid('2a8648ce3d040302'));
const COMMON_NAME = '550403';
const BASIC_CONSTRAINTS = '551d13';
const SUBJECT_ALT_NAME = '551d11';
const name = (text) => seq(tlv(0x31, seq(oid(COMMON_NAME), tlv(0x0c, Buffer.from(text, 'utf8')))));

/** From the start of 2026 for a hundred years: what limits it is the key, not a date. */
const FROM = Date.UTC(2026, 0, 1);
const UNTIL = Date.UTC(2126, 0, 1);

/** A certificate for `key` (an EC private key), signed by itself, as PEM. The same key always gets the same names and dates. */
export function selfSigned(key) {
  const spki = createPublicKey(key).export({ type: 'spki', format: 'der' });
  const serial = createHash('sha256').update(spki).digest().subarray(0, 16);
  const who = name('Prisms on this computer');
  const certificate = seq(
    tlv(0xa0, integer(Buffer.from([2]))), // version 3
    integer(serial),
    ECDSA_SHA256,
    who,
    seq(time(FROM), time(UNTIL)),
    who,
    spki,
    tlv(
      0xa3,
      seq(
        seq(oid(BASIC_CONSTRAINTS), tlv(0x01, Buffer.from([0xff])), tlv(0x04, seq())), // not an authority
        seq(oid(SUBJECT_ALT_NAME), tlv(0x04, seq(tlv(0x82, Buffer.from('prisms.local'))))),
      ),
    ),
  );
  const der = seq(certificate, ECDSA_SHA256, bits(sign('sha256', certificate, key)));
  return `-----BEGIN CERTIFICATE-----\n${der.toString('base64').replace(/.{64}(?=.)/g, '$&\n')}\n-----END CERTIFICATE-----\n`;
}

/** The names a certificate is for ("DNS:a.ts.net, DNS:b"), lowercase. */
export function namesOf(pem) {
  return [...(new X509Certificate(pem).subjectAltName ?? '').matchAll(/DNS:([^,\s]+)/g)].map((m) => m[1].toLowerCase());
}

/** No I, L, O or U: what is read aloud or compared at a glance should not look like something else (Crockford's base 32). */
const LETTERS = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * The code both screens show for a key: `K7QF-2M9X-RT4B`. Sixty bits of its fingerprint,
 * so nobody can go on making keys until one happens to have the same. The phone works it
 * out by itself (apps/mobile/src/session/computer-code.ts).
 */
export function computerCode(id) {
  const digest = createHash('sha256').update(Buffer.from(id, 'base64')).digest();
  let value = digest.readBigUInt64BE(0) >> 4n;
  let out = '';
  for (let i = 0; i < 12; i += 1) {
    out = LETTERS[Number(value & 31n)] + out;
    value >>= 5n;
  }
  return out.replace(/.{4}(?=.)/g, '$&-');
}
