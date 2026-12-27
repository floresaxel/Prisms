#!/usr/bin/env node
/**
 * Reads the Xcode project `expo prebuild` made (apps/mobile/ios) and says what is
 * wrong with it, without a Mac:
 *
 *   npx expo prebuild --platform ios --no-install   (Linux, WSL or a Mac)
 *   node apps/mobile/scripts/check-ios-project.mjs
 *
 * Xcode answers a broken reference with "the project is damaged", or by quietly
 * leaving a file out. This looks for the reasons: ids that lead nowhere, files that
 * are not on disk, an extension that is not carried by the app, versions and bundle
 * ids that don't go together, and settings the app can't do without.
 */
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { argv, exit } from 'node:process';
import { fileURLToPath } from 'node:url';

const mobile = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ios = resolve(argv[2] ?? join(mobile, 'ios'));
const require = createRequire(join(mobile, 'package.json'));
// neither is the app's own dependency: they come with Expo's config plugins
const plugins = createRequire(createRequire(require.resolve('expo/package.json')).resolve('@expo/config-plugins'));
const xcode = plugins('xcode');
const plist = plugins('@expo/plist').default;
const { TARGETS } = require('./plugins/with-ios-extensions.js');

const wrong = [];
const check = (ok, what) => {
  if (!ok) wrong.push(what);
};
const bare = (s) => String(s ?? '').replace(/^"|"$/g, '');
const readPlist = (path) => plist.parse(readFileSync(join(ios, path), 'utf8'));

const project = xcode.project(join(ios, 'Prisms.xcodeproj', 'project.pbxproj'));
project.parseSync();
const { objects, rootObject } = project.hash.project;

/** Every object by its id, whatever its kind. */
const byId = new Map();
for (const [isa, section] of Object.entries(objects)) {
  for (const [id, value] of Object.entries(section)) {
    if (id.endsWith('_comment')) continue;
    check(!byId.has(id), `id ${id} is used twice`);
    check(bare(value.isa) === isa, `${id} is a ${value.isa} among the ${isa}`);
    byId.set(id, value);
  }
}

// ── every id leads somewhere ─────────────────────────────────────────────────
const LINKS = ['buildConfigurationList', 'productReference', 'fileRef', 'target', 'targetProxy', 'containerPortal', 'remoteGlobalIDString', 'mainGroup', 'productRefGroup', 'baseConfigurationReference'];
const LISTS = ['children', 'files', 'buildPhases', 'buildConfigurations', 'dependencies', 'targets'];
for (const [id, o] of byId) {
  for (const k of LINKS) if (o[k] !== undefined && k in o) check(byId.has(o[k]) || o[k] === rootObject, `${o.isa} ${id}: ${k} leads nowhere (${o[k]})`);
  for (const k of LISTS) for (const item of Array.isArray(o[k]) ? o[k] : []) check(byId.has(item.value), `${o.isa} ${id}: ${k} has ${item.comment ?? '?'}, which leads nowhere`);
}

// ── every file is there, and in the navigator once ───────────────────────────
const placed = new Map();
const walk = (id, at) => {
  const o = byId.get(id);
  if (!o) return;
  const here = o.path !== undefined && bare(o.sourceTree) === '<group>' ? join(at, bare(o.path)) : at;
  if (bare(o.isa) === 'PBXFileReference') {
    check(!placed.has(id), `${here} is in the navigator twice`);
    placed.set(id, here);
    // products are made by the build, Pods-*.xcconfig and the modules provider by `pod install`
    if (bare(o.sourceTree) === '<group>' && !/Pods|ExpoModulesProvider/.test(here)) check(existsSync(here), `${here} is in the project but not on disk`);
  }
  for (const child of o.children ?? []) walk(child.value, here);
};
walk(byId.get(rootObject).mainGroup, ios);
for (const [id, o] of byId) if (o.isa === 'PBXBuildFile' && o.fileRef) check(placed.has(o.fileRef), `build file ${id} is of a file that is in no group`);

// ── the app and what it carries ──────────────────────────────────────────────
const targets = byId.get(rootObject).targets.map((t) => ({ id: t.value, ...byId.get(t.value) }));
const settingsOf = (target) => byId.get(target.buildConfigurationList).buildConfigurations.map((c) => byId.get(c.value).buildSettings);
const phasesOf = (target) => target.buildPhases.map((p) => ({ comment: p.comment, ...byId.get(p.value) }));
const app = targets.find((t) => bare(t.productType) === 'com.apple.product-type.application');
const appInfo = readPlist('Prisms/Info.plist');
const appRights = readPlist('Prisms/Prisms.entitlements');
const appId = bare(settingsOf(app)[0].PRODUCT_BUNDLE_IDENTIFIER);
const group = `group.${appId}`;

const appPhases = phasesOf(app);
const embeds = appPhases.filter((p) => p.isa === 'PBXCopyFilesBuildPhase' && Number(p.dstSubfolderSpec) === 13);
check(embeds.length === 1, `the app has ${embeds.length} phases that embed extensions, not one`);
const at = (test) => appPhases.findIndex(test);
const lastScript = at((p) => p.isa === 'PBXShellScriptBuildPhase' && /Bundle React Native/.test(p.comment ?? ''));
check(lastScript < 0 || at((p) => p === embeds[0]) < lastScript, 'extensions are embedded after the JavaScript bundle: Xcode finds a cycle in that');

for (const { name, id, minimum, entitled } of TARGETS) {
  const target = targets.find((t) => bare(t.name) === name);
  if (!target) {
    wrong.push(`there is no target ${name}`);
    continue;
  }
  check(bare(target.productType) === 'com.apple.product-type.app-extension', `${name} is no app extension`);
  check(app.dependencies.some((d) => byId.get(d.value).target === target.id), `the app does not wait for ${name}`);
  check((embeds[0]?.files ?? []).some((f) => byId.get(f.value).fileRef === target.productReference), `the app does not carry ${name}`);
  const sources = phasesOf(target).find((p) => p.isa === 'PBXSourcesBuildPhase')?.files ?? [];
  check(sources.length >= 2, `${name} compiles ${sources.length} files`);
  const info = readPlist(`${name}/Info.plist`);
  for (const s of settingsOf(target)) {
    check(bare(s.PRODUCT_BUNDLE_IDENTIFIER) === `${appId}.${id}`, `${name}: its bundle id ${s.PRODUCT_BUNDLE_IDENTIFIER} does not begin with the app's`);
    check(bare(s.MARKETING_VERSION) === appInfo.CFBundleShortVersionString, `${name}: version ${s.MARKETING_VERSION}, the app's is ${appInfo.CFBundleShortVersionString}`);
    check(bare(s.CURRENT_PROJECT_VERSION) === appInfo.CFBundleVersion, `${name}: build ${s.CURRENT_PROJECT_VERSION}, the app's is ${appInfo.CFBundleVersion}`);
    check(bare(s.IPHONEOS_DEPLOYMENT_TARGET) === minimum, `${name}: made for iOS ${s.IPHONEOS_DEPLOYMENT_TARGET}`);
    check(existsSync(join(ios, bare(s.INFOPLIST_FILE))), `${name}: no ${s.INFOPLIST_FILE}`);
    if (entitled) check(existsSync(join(ios, bare(s.CODE_SIGN_ENTITLEMENTS))), `${name}: no entitlements`);
  }
  if (entitled) {
    check(info.PrismsAppGroup === group, `${name} looks for the app group ${info.PrismsAppGroup}`);
    check(readPlist(`${name}/${name}.entitlements`)['com.apple.security.application-groups']?.includes(group), `${name} may not use ${group}`);
  }
}

// ── what the app itself needs to be allowed ──────────────────────────────────
check(appInfo.PrismsAppGroup === group && appRights['com.apple.security.application-groups']?.includes(group), `the app may not use ${group}`);
check(!('aps-environment' in appRights), 'the app asks for push messages, which it does not use and a free Apple account cannot sign');
check(appInfo.NSSupportsLiveActivities === true, 'no Live Activities');
check(appInfo.NSBonjourServices?.includes('_prisms._tcp'), 'the app may not look for the computer');
check((appInfo.NSLocalNetworkUsageDescription ?? '') !== '', 'the app does not say why it uses the local network');
check(appInfo.NSAppTransportSecurity?.NSAllowsArbitraryLoads !== true, 'the app may load anything from anywhere without encryption');
check(appInfo.CFBundleURLTypes?.some((t) => t.CFBundleURLSchemes.includes('prisms')), 'the app does not open prisms:// links');
const fonts = appInfo.UIAppFonts ?? [];
const wanted = require('./app.json').expo.plugins.find((p) => p[0] === 'expo-font')[1];
check(fonts.length === wanted.fonts.length + wanted.ios.fonts.length, `${fonts.length} fonts, not ${wanted.fonts.length + wanted.ios.fonts.length}`);
const resources = appPhases.find((p) => p.comment === 'Resources').files.map((f) => String(f.comment));
for (const font of fonts) check(resources.some((r) => r.startsWith(font)), `${font} is listed but not in the app`);

// ── the Podfile ──────────────────────────────────────────────────────────────
const podfile = readFileSync(join(ios, 'Podfile'), 'utf8');
for (const [what, times] of [['react_native_post_install(', 1], ["target.name == 'fmt'", 1], ['use_react_native!(', 1], ['use_expo_modules!', 1]]) {
  check(podfile.split(what).length - 1 === times, `the Podfile has ${podfile.split(what).length - 1} times ${what}`);
}
check(podfile.indexOf('react_native_post_install(') < podfile.indexOf("target.name == 'fmt'"), 'the Podfile sets fmt up before React Native sets up every pod');

if (wrong.length > 0) {
  globalThis.console.error(`The iOS project is not right:\n${wrong.map((w) => `  - ${w}`).join('\n')}`);
  exit(1);
}
globalThis.console.log(`The iOS project holds together: ${targets.map((t) => bare(t.name)).join(', ')} (${byId.size} objects).`);
