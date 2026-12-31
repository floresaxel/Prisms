/**
 * Passphrase encryption for portable exports (1.3 §13.1, V12). WebCrypto only
 * (browser + Node ≥20 global `crypto.subtle`) — no Node Buffer, so it runs in the
 * web bundle and the mobile/desktop JS runtimes unchanged.
 *
 * AES-256-GCM (authenticated) with a PBKDF2-SHA-256-derived key; a random salt +
 * IV per export. The envelope is a versioned JSON object so a future KDF/cipher
 * change is an explicit migration, never a silent guess (R11). A wrong passphrase
 * fails GCM authentication → `decryptExport` throws (never returns garbage).
 *
 * Version 2 (V-24) has the rest of the envelope authenticated along with the text, as
 * GCM's additional data: what a file says about how it was made can no longer be changed
 * without it failing to open. Version 1 files still open.
 *
 * On installed targets export defaults to encrypted (§13.1); on web it is opt-in.
 */

export const ENCRYPTED_EXPORT_FORMAT = 'prisms-export-enc';
export const ENCRYPTED_EXPORT_VERSION = 2;
// OWASP 2023 PBKDF2-SHA256 floor is 600k iterations (S8-F3; the old 210k figure
// is the SHA-512 floor, mis-cited). New exports use 600k; old files keep
// decrypting via their self-described `iterations`.
const PBKDF2_ITERATIONS = 600_000;
// Cap the iteration count a decrypt will honor so a crafted envelope can't hang
// the UI (a pure DoS nuisance; no confidentiality impact) — S8-F3.
const MAX_DECRYPT_ITERATIONS = 10_000_000;
const SALT_BYTES = 16;
const IV_BYTES = 12;
/** What GCM adds to the text: no ciphertext is shorter. */
const TAG_BYTES = 16;

/** The self-describing encrypted envelope written to disk (all binary fields base64). */
export interface EncryptedExport {
  format: typeof ENCRYPTED_EXPORT_FORMAT;
  version: number;
  kdf: 'PBKDF2-SHA256';
  cipher: 'AES-GCM';
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
}

const subtle = (): SubtleCrypto => {
  const c = globalThis.crypto;
  if (!c?.subtle) throw new Error('WebCrypto SubtleCrypto is unavailable in this runtime');
  return c.subtle;
};

const randomBytes = (n: number): Uint8Array => {
  const b = new Uint8Array(n);
  globalThis.crypto.getRandomValues(b);
  return b;
};

/** Uint8Array → base64 (chunked; no `...spread`, so it is safe for large exports). */
function toBase64(bytes: Uint8Array): string {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveKey(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const material = await subtle().importKey('raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return subtle().deriveKey(
    { name: 'PBKDF2', salt: salt as BufferSource, iterations, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

type EnvelopeHead = Omit<EncryptedExport, 'ciphertext'>;
/** Everything about the envelope but the text, spelled one way whoever writes it. */
const headBytes = ({ format, version, kdf, cipher, iterations, salt, iv }: EnvelopeHead): BufferSource =>
  new TextEncoder().encode(JSON.stringify([format, version, kdf, cipher, iterations, salt, iv])) as BufferSource;

/** Encrypt an export's JSON text under a passphrase. Rejects an empty passphrase. */
export async function encryptExport(plaintext: string, passphrase: string): Promise<EncryptedExport> {
  if (passphrase.length === 0) throw new Error('a passphrase is required to encrypt an export');
  const salt = randomBytes(SALT_BYTES);
  const iv = randomBytes(IV_BYTES);
  const key = await deriveKey(passphrase, salt, PBKDF2_ITERATIONS);
  const head: EnvelopeHead = {
    format: ENCRYPTED_EXPORT_FORMAT,
    version: ENCRYPTED_EXPORT_VERSION,
    kdf: 'PBKDF2-SHA256',
    cipher: 'AES-GCM',
    iterations: PBKDF2_ITERATIONS,
    salt: toBase64(salt),
    iv: toBase64(iv),
  };
  const ct = await subtle().encrypt({ name: 'AES-GCM', iv: iv as BufferSource, additionalData: headBytes(head) }, key, new TextEncoder().encode(plaintext));
  return { ...head, ciphertext: toBase64(new Uint8Array(ct)) };
}

/** True when a parsed object is an encrypted-export envelope (vs. a plaintext manifest). */
export function isEncryptedExport(value: unknown): value is EncryptedExport {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { format?: unknown }).format === ENCRYPTED_EXPORT_FORMAT
  );
}

/** The bytes of a base64 field, of the length it has to have. */
function field(env: EncryptedExport, name: 'salt' | 'iv' | 'ciphertext', fits: (bytes: number) => boolean): Uint8Array {
  const value: unknown = env[name];
  let bytes: Uint8Array | null = null;
  try {
    // `atob` skips spaces and is content without padding; a file of ours has neither
    if (typeof value === 'string' && value.length % 4 === 0 && !/\s/.test(value)) bytes = fromBase64(value);
  } catch {
    /* not base64 */
  }
  if (bytes === null || !fits(bytes.length)) throw new Error(`encrypted export is damaged (${name})`);
  return bytes;
}

/**
 * Decrypt an envelope. Wrong passphrase / tampered ciphertext → throws (GCM auth).
 *
 * V-24: every field is checked before any of it is used. The file is somebody's word for
 * how it was made, and reading "a KDF I don't know" as the one we do would hide that.
 */
export async function decryptExport(env: EncryptedExport, passphrase: string): Promise<string> {
  if (!isEncryptedExport(env)) throw new Error('not a prisms encrypted export');
  if (!Number.isInteger(env.version) || env.version < 1) throw new Error('encrypted export is damaged (version)');
  if (env.version > ENCRYPTED_EXPORT_VERSION) {
    throw new Error(`encrypted export version ${env.version} is newer than this app supports (${ENCRYPTED_EXPORT_VERSION})`);
  }
  if (env.kdf !== 'PBKDF2-SHA256') throw new Error('encrypted export uses an unknown key derivation');
  if (env.cipher !== 'AES-GCM') throw new Error('encrypted export uses an unknown cipher');
  if (!Number.isInteger(env.iterations) || env.iterations < 1 || env.iterations > MAX_DECRYPT_ITERATIONS) {
    throw new Error(`encrypted export iteration count ${env.iterations} is out of the accepted range (1..${MAX_DECRYPT_ITERATIONS})`);
  }
  const salt = field(env, 'salt', (n) => n === SALT_BYTES);
  const iv = field(env, 'iv', (n) => n === IV_BYTES);
  const ciphertext = field(env, 'ciphertext', (n) => n >= TAG_BYTES);
  const key = await deriveKey(passphrase, salt, env.iterations);
  let plain: ArrayBuffer;
  try {
    plain = await subtle().decrypt({ name: 'AES-GCM', iv: iv as BufferSource, ...(env.version >= 2 && { additionalData: headBytes(env) }) }, key, ciphertext as BufferSource);
  } catch {
    throw new Error('decryption failed — wrong passphrase or corrupted file');
  }
  return new TextDecoder().decode(plain);
}
