/**
 * M13 — client portability boundary (1.3 §13.1/§13.2): passphrase encryption,
 * on-disk (de)serialization + version gating, the import HLC-monotonicity floor,
 * and the secure-storage / db-encryption adapter ports.
 */
import {
  EXPORT_FORMAT,
  EXPORT_FORMAT_VERSION,
  hlcCompareEncoded,
  type ExportManifest,
} from '@prisms/core';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  createHlc,
  createMemorySecureStorage,
  createStaticDbEncryption,
  createWebSecureStorage,
  decryptExport,
  encryptExport,
  exportFilename,
  ImportFormatError,
  isEncryptedExport,
  loadImportedHlcFloor,
  noopDbEncryption,
  observeImportedHlc,
  parseImportFile,
  persistImportedHlc,
  serializeExport,
  __resetHlcFloorForTests,
} from '@prisms/ui';

const HIGH_WATER = 'ffffffffffff-000a-web-exporter';
const manifest: ExportManifest = {
  format: EXPORT_FORMAT,
  format_version: EXPORT_FORMAT_VERSION,
  schema_version: 1,
  exported_at: '2026-06-30T12:00:00.000Z',
  device_id: 'web-exporter',
  hlc_high_water: HIGH_WATER,
  tables: { nodes: [{ id: 'n1', title: 'Task', user_id: 'u1' }], user_settings: [] },
  command_history: [{ id: 'c1', name: 'node.rename' }],
};

afterEach(() => __resetHlcFloorForTests());

describe('export crypto (§13.1)', () => {
  let sharedEnv: Awaited<ReturnType<typeof encryptExport>>;

  beforeAll(async () => {
    sharedEnv = await encryptExport('hello world', 'correct horse');
  });

  it('encrypt → decrypt round-trips the plaintext', async () => {
    expect(isEncryptedExport(sharedEnv)).toBe(true);
    expect(sharedEnv.ciphertext).not.toContain('hello');
    expect(await decryptExport(sharedEnv, 'correct horse')).toBe('hello world');
  });

  it('a wrong passphrase fails authentication (never returns garbage)', async () => {
    await expect(decryptExport(sharedEnv, 'wrong')).rejects.toThrow(/wrong passphrase|decryption failed/i);
  });

  it('rejects an empty passphrase and a newer envelope version', async () => {
    await expect(encryptExport('x', '')).rejects.toThrow(/passphrase/i);
    await expect(decryptExport({ ...sharedEnv, version: sharedEnv.version + 1 }, 'correct horse')).rejects.toThrow(/newer/i);
  });

  it('new exports use the 600k OWASP SHA-256 iteration floor (S8-F3)', () => {
    expect(sharedEnv.iterations).toBe(600_000);
  });

  it('decrypt rejects an out-of-range iteration count (DoS guard, S8-F3)', async () => {
    await expect(decryptExport({ ...sharedEnv, iterations: 1_000_000_000 }, 'correct horse')).rejects.toThrow(/out of the accepted range/i);
    await expect(decryptExport({ ...sharedEnv, iterations: 0 }, 'correct horse')).rejects.toThrow(/out of the accepted range/i);
    for (const iterations of [Number.NaN, 1.5, '600000', undefined]) await expect(decryptExport({ ...sharedEnv, iterations: iterations as number }, 'correct horse')).rejects.toThrow(/out of the accepted range/i);
    // a fresh envelope still round-trips (the self-described `iterations` is honored
    // within 1..10M, so old 210k files keep decrypting — backward compatible).
    expect(await decryptExport(sharedEnv, 'correct horse')).toBe('hello world');
  });
});

describe('V-24 — the envelope is what it says, or it does not open', () => {
  const open = (env: object) => decryptExport(env as Parameters<typeof decryptExport>[0], 'p');

  it.each([
    ['version 0', { version: 0 }, /damaged \(version\)/],
    ['a negative version', { version: -1 }, /damaged \(version\)/],
    ['no version', { version: undefined }, /damaged \(version\)/],
    ['a version that is no number', { version: Number.NaN }, /damaged \(version\)/],
    ['another key derivation', { kdf: 'scrypt' }, /key derivation/],
    ['another cipher', { cipher: 'AES-CBC' }, /cipher/],
    ['a salt that is not base64', { salt: '!!!!' }, /damaged \(salt\)/],
    ['a short salt', { salt: btoa('x'.repeat(8)) }, /damaged \(salt\)/],
    ['a long IV', { iv: btoa('x'.repeat(16)) }, /damaged \(iv\)/],
    ['no IV', { iv: undefined }, /damaged \(iv\)/],
    ['a text too short to be one', { ciphertext: btoa('x') }, /damaged \(ciphertext\)/],
    ['spaces in the text', { ciphertext: 'AAAA AAA' }, /damaged \(ciphertext\)/],
  ])('%s', async (_, change, reason) => {
    await expect(open({ ...(await encryptExport('x', 'p')), ...change })).rejects.toThrow(reason);
  });

  it('nothing it says about itself can be changed: it is all part of what is authenticated', async () => {
    const env = await encryptExport('x', 'p');
    // as version 1, the same bytes would have to have been made without that
    await expect(open({ ...env, version: 1 })).rejects.toThrow(/decryption failed/);
  });

  it('a file from before still opens', async () => {
    // made by version 1 of encryptExport: no additional data, 1,000 iterations to keep this quick
    const salt = new Uint8Array(16).fill(7);
    const iv = new Uint8Array(12).fill(9);
    const material = await crypto.subtle.importKey('raw', new TextEncoder().encode('p'), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 1_000, hash: 'SHA-256' }, material, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
    const text = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode('from before')));
    const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
    expect(await open({ format: 'prisms-export-enc', version: 1, kdf: 'PBKDF2-SHA256', cipher: 'AES-GCM', iterations: 1_000, salt: b64(salt), iv: b64(iv), ciphertext: b64(text) })).toBe('from before');
  });
});

describe('serialize / parse import file (§13.1)', () => {
  it('plaintext round-trips through serialize → parse', async () => {
    const text = await serializeExport(manifest);
    expect(isEncryptedExport(JSON.parse(text))).toBe(false);
    expect(await parseImportFile(text)).toEqual(manifest);
  });

  it('encrypted round-trips only with the passphrase', async () => {
    const text = await serializeExport(manifest, { passphrase: 'pw123' });
    expect(isEncryptedExport(JSON.parse(text))).toBe(true);
    await expect(parseImportFile(text)).rejects.toBeInstanceOf(ImportFormatError);
    await expect(parseImportFile(text, { passphrase: 'nope' })).rejects.toBeInstanceOf(ImportFormatError);
    expect(await parseImportFile(text, { passphrase: 'pw123' })).toEqual(manifest);
  });

  it('rejects garbage, a wrong format tag, and a newer format version (R11)', async () => {
    await expect(parseImportFile('{not json')).rejects.toBeInstanceOf(ImportFormatError);
    await expect(parseImportFile(JSON.stringify({ format: 'other', format_version: 1 }))).rejects.toBeInstanceOf(ImportFormatError);
    await expect(
      parseImportFile(JSON.stringify({ ...manifest, format_version: EXPORT_FORMAT_VERSION + 1 })),
    ).rejects.toThrow(/not supported/i);
  });

  it('V-04: a file nested past the limit is refused, not a crash', async () => {
    let deep = '1';
    for (let i = 0; i < 20_000; i += 1) deep = `[${deep}]`;
    const text = JSON.stringify({ ...manifest, tables: { nodes: [{ id: 'n1', attributes: 'HERE' }] } }).replace('"HERE"', deep);
    await expect(parseImportFile(text)).rejects.toBeInstanceOf(ImportFormatError);
  });

  it('V-23: exportFilename has nothing in it that a file system reads', () => {
    expect(exportFilename('../../2026\\x/y', false)).toMatch(/^prisms-export_[A-Za-z0-9_-]+\.json$/);
  });

  it('exportFilename encodes the timestamp and encryption flag', () => {
    expect(exportFilename('2026-06-30T12:00:00.000Z', false)).toBe('prisms-export_2026-06-30_12-00-00-000.json');
    expect(exportFilename('2026-06-30T12:00:00.000Z', true)).toBe('prisms-export_2026-06-30_12-00-00-000.enc.json');
  });
});

describe('import HLC floor — monotonicity (§13.1, R20)', () => {
  it('a command minted after observing the high-water orders AFTER it', () => {
    observeImportedHlc(HIGH_WATER);
    const next = createHlc('web-importer')();
    expect(hlcCompareEncoded(next, HIGH_WATER)).toBe(1);
  });

  it('even a createHlc constructed BEFORE the import dominates once it observes', () => {
    const tick = createHlc('web-importer'); // constructed first
    observeImportedHlc(HIGH_WATER); // import happens mid-session
    expect(hlcCompareEncoded(tick(), HIGH_WATER)).toBe(1);
  });

  it('persist + reload re-observes the floor from storage', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    persistImportedHlc(HIGH_WATER, storage);
    expect(store.get('prisms.hlc_floor')).toBe(HIGH_WATER);

    // a fresh "session": clear the in-memory floor, then load from storage
    __resetHlcFloorForTests();
    loadImportedHlcFloor(storage);
    expect(hlcCompareEncoded(createHlc('web-importer')(), HIGH_WATER)).toBe(1);
  });

  it('seeds a fresh clock from the persisted last tick so a restart cannot regress (§7.9a, S7-F8)', () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
    };
    // session 1: tick at a HIGH wall time; the tick persists to storage.
    vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
    const first = createHlc('web-1', storage)();
    expect(store.get('prisms.hlc_last')).toBe(first);

    // session 2 (restart) with the wall clock REGRESSED to 2020: a fresh clock
    // seeds from the persisted 2030 tick, so the new HLC still dominates.
    vi.setSystemTime(new Date('2020-01-01T00:00:00.000Z'));
    const second = createHlc('web-1', storage)();
    expect(hlcCompareEncoded(second, first)).toBe(1);
    vi.useRealTimers();
  });
});

describe('adapter ports (§13.2/§13.3)', () => {
  it('web secure storage delegates to a Storage', async () => {
    const backing = new Map<string, string>();
    const ss = createWebSecureStorage({
      getItem: (k) => backing.get(k) ?? null,
      setItem: (k, v) => void backing.set(k, v),
      removeItem: (k) => void backing.delete(k),
    });
    await ss.set('k', 'v');
    expect(await ss.get('k')).toBe('v');
    await ss.delete('k');
    expect(await ss.get('k')).toBeNull();
  });

  it('memory secure storage seeds and round-trips', async () => {
    const ss = createMemorySecureStorage({ seeded: '1' });
    expect(await ss.get('seeded')).toBe('1');
    expect(await ss.get('missing')).toBeNull();
  });

  it('db-encryption port: noop is plaintext, static yields a key', async () => {
    expect(noopDbEncryption.enabled).toBe(false);
    expect(await noopDbEncryption.key()).toBeNull();
    const enc = createStaticDbEncryption('sqlcipher-key');
    expect(enc.enabled).toBe(true);
    expect(await enc.key()).toBe('sqlcipher-key');
  });
});
