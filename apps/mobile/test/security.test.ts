/** The security audit of 2026-12-29, phone side: what is said about errors, and how the app is set up. */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { readProblems, recordProblem, redact } from '../src/lib/problems';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file: string) => readFileSync(path.join(root, file), 'utf8');
const app = JSON.parse(read('app.json')) as { expo: { ios: { infoPlist: { NSAppTransportSecurity: object } }; android: { allowBackup: boolean }; plugins: (string | [string, object])[] } };
const native = 'modules/prisms-native';

describe('V-28 — what a noted problem says', () => {
  beforeEach(() => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
  });

  it.each([
    ['Network request failed: https://192.168.1.20:8787/api/auth/sign-in/email?x=1', 'Network request failed: https://[address]'],
    ['connect 192.168.1.20:8787 refused', 'connect [address] refused'],
    ['no account for nora.b@prisms.example', 'no account for [email]'],
    ['Cookie: better-auth.session_token=abc.def; other', 'Cookie: [left out]; other'],
    ['Authorization: Bearer eyJhbGciOiJ', 'Authorization: [left out]'],
    ['bad token eyJhbGciOiJFZERTQSJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlc2ln here', 'bad token [left out] here'],
    ['row 01a2a953-8ac6-76a3-895d-5822a5240b98 is gone', 'row [id] is gone'],
    ['{"password":"hunter2","n":1}', '{"password":"[left out]","n":1}'],
  ])('%s', (said, kept) => {
    const out = redact(said);
    expect(out).toBe(kept);
  });

  it('keeps what helps: the kind of error and where', () => {
    expect(redact("TypeError: Cannot read property 'title' of undefined\n    at TaskRow (index.android.bundle:1:23456)")).toBe("TypeError: Cannot read property 'title' of undefined\n    at TaskRow (index.android.bundle:1:23456)");
  });

  it('is what is kept, message and stack', () => {
    recordProblem('app', new Error('could not reach https://homebox.local:8787 as nora@prisms.example'));
    const [p] = readProblems();
    expect(JSON.stringify(p)).not.toMatch(/homebox|nora/);
    recordProblem('app', new Error('could not reach https://other.local:8787 as nora@prisms.example'));
    expect(readProblems()).toHaveLength(1); // the same thing again, but for the address
  });
});

describe('V-10 — the app is not let out without encryption', () => {
  it('on either phone', () => {
    const properties = app.expo.plugins.find((p): p is [string, { android: { usesCleartextTraffic: boolean } }] => Array.isArray(p) && p[0] === 'expo-build-properties')!;
    expect(properties[1].android.usesCleartextTraffic).toBe(false);
    // the computer's certificate is its own: iOS may be asked about those on the local network, and nowhere else
    expect(app.expo.ios.infoPlist.NSAppTransportSecurity).toEqual({ NSAllowsArbitraryLoads: false, NSAllowsLocalNetworking: true });
  });

  it('and no code of ours names an address without it', () => {
    for (const file of ['src/session/server.ts', 'src/session/address.ts', 'src/session/sync.ts', 'src/session/welcome.tsx', `${native}/ios/Pairing.swift`]) expect(read(file), file).not.toMatch(/['"`]http:\/\//);
  });
});

describe('V-27: a link', () => {
  it('that starts clocks asks first: any web page can open one', () => {
    const links = read('src/lib/links.tsx');
    const resume = /case 'resume':([\s\S]*?)\n {6}case /.exec(links)![1]!;
    expect(resume).toContain('askFirst({');
    expect(resume.match(/resumeFromBreak/g)).toHaveLength(1);
    expect(resume).toMatch(/onYes: \(\) => void latest\.current\.resumeFromBreak\(\)/);
  });
});

describe('what the native side is held to', () => {
  const kotlin = read(`${native}/android/src/main/java/com/prisms/nativebits/PrismsNativeModule.kt`);
  const trust = read(`${native}/android/src/main/java/com/prisms/nativebits/ComputerTrust.kt`);
  const inbox = read(`${native}/ios/SharedInbox.swift`);

  it('V-28: a locked screen shows a clock, not what it is for', () => {
    expect(kotlin).toContain('.setVisibility(NotificationCompat.VISIBILITY_PRIVATE)');
    expect(kotlin).toMatch(/setPublicVersion\(clock\(if \(o\.countdown\) "On a break" else "Timer running", null\)/);
  });

  it('V-27: what other apps share has a limit', () => {
    expect(kotlin).toMatch(/both\.take\(MOST_SHARED\)/);
    expect(kotlin).toContain('MOST_SHARED = 8_000');
    expect(inbox).toMatch(/most = 20\b/);
    expect(inbox).toContain('guard waiting.count < most else { return false }');
  });

  it('V-09: a sign-in only moves to an encrypted address, and leaves the old one', () => {
    expect(kotlin).toContain('if (new.scheme != "https") return false');
    expect(kotlin).toContain('Secure; HttpOnly; SameSite=Lax');
    expect(kotlin).toMatch(/jar\.setCookie\(from, .*Max-Age=0/);
    const swift = read(`${native}/ios/Pairing.swift`);
    expect(swift).toContain('target.scheme == "https"');
    expect(swift).toContain('jar.deleteCookie(cookie)');
  });

  it('V-10: a port from the network is a port', () => {
    expect(kotlin).toContain('if (at in 1..65535)');
    expect(trust).toContain('if (port !in 1..65535) return null');
  });

  it('the check is put in place by a class Expo finds, which goes by the name of the file', () => {
    const hook = read(`${native}/android/src/main/java/com/prisms/nativebits/PrismsNativePackage.kt`);
    // what Expo's generator looks for, in a file called …Package.kt
    expect(hook).toMatch(/^import expo\.modules\.core\.interfaces\.Package$/m);
    expect(hook).toMatch(/class PrismsNativePackage : Package \{/);
    expect(hook).toContain('ComputerTrust.install(application)');
  });

  it('only listening to a stranger accepts any certificate; everything else checks the key', () => {
    expect(trust.match(/HostnameVerifier \{ _, _ -> true \}/g)).toHaveLength(1);
    const [client, listening] = trust.split('fun identify(');
    expect(listening).toContain('HostnameVerifier { _, _ -> true }');
    expect(client).toContain('system.checkServerTrusted(chain, authType)');
  });
});
