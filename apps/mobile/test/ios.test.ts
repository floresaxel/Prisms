/**
 * What can be known about the iPhone app without a Mac. The compiler has the last
 * word on the Swift (`.github/workflows/ios.yml`); these are the mistakes it does
 * not see, because each half is right on its own.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import app from '../app.json';
import { FONT_FILES, nameInside } from '../src/fonts';
import { readLink } from '../src/lib/link-target';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts: string[]) => readFileSync(path.join(root, ...parts), 'utf8');
const swift = readdirSync(path.join(root, 'modules/prisms-native/ios'))
  .filter((f) => f.endsWith('.swift'))
  .map((f) => read('modules/prisms-native/ios', f))
  .join('\n');

describe('fonts', () => {
  const { fonts: listed, ios } = (app.expo.plugins.find((p) => Array.isArray(p) && p[0] === 'expo-font') as [string, { fonts: string[]; ios: { fonts: string[] } }])[1];

  /** The PostScript name (id 6) in a TrueType file's `name` table. */
  function postScriptName(file: string): string | null {
    const b = readFileSync(path.join(root, file));
    for (let i = 0, o = 12; i < b.readUInt16BE(4); i++, o += 16) {
      if (b.toString('latin1', o, o + 4) !== 'name') continue;
      const table = b.readUInt32BE(o + 8);
      const words = table + b.readUInt16BE(table + 4);
      for (let k = 0; k < b.readUInt16BE(table + 2); k++) {
        const r = table + 6 + 12 * k;
        // platform 3 is Windows: two bytes a letter
        if (b.readUInt16BE(r) !== 3 || b.readUInt16BE(r + 6) !== 6) continue;
        const at = words + b.readUInt16BE(r + 10);
        return Buffer.from(b.subarray(at, at + b.readUInt16BE(r + 8))).swap16().toString('utf16le');
      }
    }
    return null;
  }

  it('are asked for by the name iOS knows them by', () => {
    for (const file of Object.values(FONT_FILES)) {
      const at = listed.find((f) => path.basename(f, '.ttf') === file);
      expect(at, `${file} is embedded`).toBeDefined();
      expect(postScriptName(at!)).toBe(nameInside(file));
    }
    expect(listed).toHaveLength(Object.keys(FONT_FILES).length);
  });

  it('have a slanted face for the weights notes are written in, for iOS slants nothing itself', () => {
    expect(ios.fonts.map(postScriptName)).toEqual(['Inter-Italic', 'Inter-MediumItalic', 'Inter-SemiBoldItalic']);
  });
});

describe('the native module', () => {
  const kotlin = read('modules/prisms-native/android/src/main/java/com/prisms/nativebits/PrismsNativeModule.kt');
  const wanted = /interface NativeBits \{([\s\S]*?)\n\}/.exec(read('modules/prisms-native/index.ts'))![1]!;
  const functions = [...wanted.matchAll(/^ {2}(\w+)(\??)\(/gm)].map((m) => ({ name: m[1]!, optional: m[2] === '?' })).filter((f) => f.name !== 'addListener');
  const has = (source: string, name: string) => new RegExp(`Function\\("${name}"\\)`).test(source);

  it('has every function on both phones', () => {
    expect(functions.length).toBeGreaterThan(8);
    for (const { name, optional } of functions) {
      expect(has(swift, name), `Swift: ${name}`).toBe(true);
      if (!optional) expect(has(kotlin, name), `Kotlin: ${name}`).toBe(true);
    }
  });

  it('takes the same details on both', () => {
    const fields = (source: string, type: string, field: RegExp) => [...new RegExp(`(?:class|struct) ${type}\\s*:\\s*Record \\{([\\s\\S]*?)\\n\\}`).exec(source)![1]!.matchAll(field)].map((m) => m[1]);
    for (const type of ['LiveOptions', 'ShortcutSpec']) expect(fields(swift, type, /@Field var (\w+)/g), type).toEqual(fields(kotlin, type, /@Field val (\w+)/g));
  });

  it('names classes that exist', () => {
    const { apple } = JSON.parse(read('modules/prisms-native/expo-module.config.json')) as { apple: Record<string, string[]> };
    for (const name of Object.values(apple).flat()) expect(swift).toMatch(new RegExp(`public final class ${name}\\b`));
  });
});

describe('what the parts call each other', () => {
  const { TARGETS } = createRequire(import.meta.url)('../plugins/with-ios-extensions.js') as { TARGETS: { name: string; shared: string[] }[] };

  it('is the same on both sides', () => {
    // the service: asked for in Swift, allowed in app.json, answered by the computer
    const service = /bonjour\(type: "([^"]+)"/.exec(swift)![1]!;
    expect(app.expo.ios.infoPlist.NSBonjourServices).toEqual([service]);
    expect(readFileSync(path.resolve(root, '../../scripts/phone-mdns.mjs'), 'utf8')).toContain(`'${service}.local'`);
    // the drawer the share sheet leaves things in
    expect(read('modules/prisms-native/ios/SharedInbox.swift')).toContain('"PrismsAppGroup"');
    expect(read('plugins/with-ios-extensions.js')).toContain('modResults.PrismsAppGroup');
    expect(read('targets/PrismsShare/Info.plist')).toContain('<key>PrismsAppGroup</key>');
  });

  it('finds the shared files where they are', () => {
    for (const t of TARGETS) for (const f of t.shared) expect(swift).toContain(read('modules/prisms-native/ios', f));
    expect(readdirSync(path.join(root, 'targets')).sort()).toEqual(TARGETS.map((t) => t.name).sort());
  });

  it('opens the app with links it follows', () => {
    const share = read('targets/PrismsShare/ShareViewController.swift');
    const link = /"(prisms:\/\/[^"\\]+)\\\(/.exec(share)![1]!;
    expect(readLink(`${link}${encodeURIComponent('50% + more & #home\nhttps://a.example/?q=1&r=2')}`)).toEqual({ kind: 'add', text: '50% + more & #home\nhttps://a.example/?q=1&r=2' });
  });

  it('runs before expo-notifications, whose push entitlement it takes back out', () => {
    const names = app.expo.plugins.map((p) => (Array.isArray(p) ? p[0] : p));
    expect(names.indexOf('./plugins/with-ios-extensions')).toBeLessThan(names.indexOf('expo-notifications'));
  });
});
