/* eslint-disable */
/**
 * What the iPhone app has beyond the app itself, put into the Xcode project every
 * time `expo prebuild` makes it anew:
 *
 *   PrismsLive    the running timer on the Lock Screen and in the Dynamic Island
 *   PrismsShare   "Share → Prisms" in other apps
 *
 * Their code is in `targets/<name>`. A file that the app's own native module needs
 * as well lives there (`modules/prisms-native/ios`) and is copied, so that both
 * sides always agree on what they hand each other.
 *
 * The project is written to directly rather than with `addTarget` of the `xcode`
 * package: with more than one extension that puts both into the first one's copy
 * phase, and it sets few of the settings a Swift target needs. Every id is made
 * from the name of the thing, so the same input always gives the same project.
 *
 * List this BEFORE expo-notifications in app.json. The mods of a plugin that is
 * listed earlier run later, and `aps-environment` has to be there to be removed.
 */
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { withDangerousMod, withEntitlementsPlist, withInfoPlist, withPodfile, withXcodeProject } = require('expo/config-plugins');

const NATIVE = 'modules/prisms-native/ios';

const TARGETS = [
  { name: 'PrismsLive', id: 'live', minimum: '16.2', shared: ['LiveTimerAttributes.swift'], entitled: false },
  { name: 'PrismsShare', id: 'share', minimum: '15.1', shared: ['SharedInbox.swift'], entitled: true },
];

const EMBED = 'Embed Foundation Extensions';
const GROUPS = 'com.apple.security.application-groups';

const groupOf = (config) => `group.${config.ios.bundleIdentifier}`;
const filesOf = (projectRoot, target) => fs.readdirSync(path.join(projectRoot, 'targets', target.name)).sort();

// ── their files ──────────────────────────────────────────────────────────────

const withFiles = (config) =>
  withDangerousMod(config, [
    'ios',
    (config) => {
      const { projectRoot, platformProjectRoot } = config.modRequest;
      for (const target of TARGETS) {
        const to = path.join(platformProjectRoot, target.name);
        fs.rmSync(to, { recursive: true, force: true });
        fs.mkdirSync(to, { recursive: true });
        const from = [...filesOf(projectRoot, target).map((f) => path.join('targets', target.name, f)), ...target.shared.map((f) => path.join(NATIVE, f))];
        for (const file of from) {
          const text = fs.readFileSync(path.join(projectRoot, file), 'utf8').replaceAll('__APP_GROUP__', groupOf(config));
          fs.writeFileSync(path.join(to, path.basename(file)), text);
        }
      }
      return config;
    },
  ]);

// ── the project ──────────────────────────────────────────────────────────────

/** Xcode's ids are 24 hex digits. */
const idFor = (...what) => createHash('sha256').update(['prisms', ...what].join('\n')).digest('hex').slice(0, 24).toUpperCase();
const quoted = (s) => `"${s}"`;

function addTarget(project, config, projectRoot, target) {
  const { objects } = project.hash.project;
  const put = (isa, id, value, comment) => {
    objects[isa] ??= {};
    objects[isa][id] = { isa, ...value };
    objects[isa][`${id}_comment`] = comment;
    return { value: id, comment };
  };
  const { name } = target;
  const bundleId = `${config.ios.bundleIdentifier}.${target.id}`;
  const product = `${name}.appex`;

  // its files, as a folder in the navigator
  const files = [...filesOf(projectRoot, target), ...target.shared];
  const swift = files.filter((f) => f.endsWith('.swift'));
  const kinds = { '.swift': 'sourcecode.swift', '.plist': 'text.plist.xml', '.entitlements': 'text.plist.entitlements', '.xcprivacy': 'text.xml' };
  const refs = files.map((file) =>
    put('PBXFileReference', idFor(name, 'file', file), { lastKnownFileType: kinds[path.extname(file)] ?? 'text', path: quoted(file), sourceTree: quoted('<group>') }, file),
  );
  const group = put('PBXGroup', idFor(name, 'group'), { children: refs, path: quoted(name), sourceTree: quoted('<group>') }, name);
  const productRef = put(
    'PBXFileReference',
    idFor(name, 'product'),
    { explicitFileType: quoted('wrapper.app-extension'), includeInIndex: 0, path: quoted(product), sourceTree: 'BUILT_PRODUCTS_DIR' },
    product,
  );

  // what is done with them
  const buildFile = (file, phase, more = {}) =>
    put('PBXBuildFile', idFor(name, phase, file.comment), { fileRef: file.value, fileRef_comment: file.comment, ...more }, `${file.comment} in ${phase}`);
  const phase = (isa, title, list) => put(isa, idFor(name, isa), { buildActionMask: 2147483647, files: list, runOnlyForDeploymentPostprocessing: 0 }, title);
  const privacy = refs.filter((r) => r.comment.endsWith('.xcprivacy'));
  const phases = [
    phase('PBXSourcesBuildPhase', 'Sources', refs.filter((r) => swift.includes(r.comment)).map((r) => buildFile(r, 'Sources'))),
    phase('PBXFrameworksBuildPhase', 'Frameworks', []),
    phase('PBXResourcesBuildPhase', 'Resources', privacy.map((r) => buildFile(r, 'Resources'))),
  ];

  // its settings: the version must be the app's own, or Apple refuses the app
  const settings = {
    APPLICATION_EXTENSION_API_ONLY: 'YES',
    CLANG_ENABLE_MODULES: 'YES',
    CODE_SIGN_STYLE: 'Automatic',
    ...(target.entitled && { CODE_SIGN_ENTITLEMENTS: quoted(`${name}/${name}.entitlements`) }),
    ...(config.ios.appleTeamId && { DEVELOPMENT_TEAM: quoted(config.ios.appleTeamId) }),
    CURRENT_PROJECT_VERSION: quoted(config.ios.buildNumber ?? '1'),
    GENERATE_INFOPLIST_FILE: 'NO',
    INFOPLIST_FILE: quoted(`${name}/Info.plist`),
    IPHONEOS_DEPLOYMENT_TARGET: target.minimum,
    LD_RUNPATH_SEARCH_PATHS: quoted('$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks'),
    MARKETING_VERSION: quoted(config.version ?? '1.0.0'),
    PRODUCT_BUNDLE_IDENTIFIER: quoted(bundleId),
    PRODUCT_NAME: quoted('$(TARGET_NAME)'),
    SKIP_INSTALL: 'YES',
    SWIFT_EMIT_LOC_STRINGS: 'NO',
    SWIFT_VERSION: '5.0',
    TARGETED_DEVICE_FAMILY: quoted(config.ios.supportsTablet ? '1,2' : '1'),
  };
  const configurations = [
    ['Debug', { ...settings, DEBUG_INFORMATION_FORMAT: 'dwarf', SWIFT_ACTIVE_COMPILATION_CONDITIONS: 'DEBUG', SWIFT_OPTIMIZATION_LEVEL: quoted('-Onone') }],
    ['Release', { ...settings, DEBUG_INFORMATION_FORMAT: quoted('dwarf-with-dsym'), SWIFT_COMPILATION_MODE: 'wholemodule', SWIFT_OPTIMIZATION_LEVEL: quoted('-O') }],
  ].map(([title, buildSettings]) => put('XCBuildConfiguration', idFor(name, 'configuration', title), { buildSettings, name: title }, title));
  const list = put(
    'XCConfigurationList',
    idFor(name, 'configurations'),
    { buildConfigurations: configurations, defaultConfigurationIsVisible: 0, defaultConfigurationName: 'Release' },
    `Build configuration list for PBXNativeTarget "${name}"`,
  );

  const native = put(
    'PBXNativeTarget',
    idFor(name, 'target'),
    {
      buildConfigurationList: list.value,
      buildConfigurationList_comment: list.comment,
      buildPhases: phases,
      buildRules: [],
      dependencies: [],
      name: quoted(name),
      productName: quoted(name),
      productReference: productRef.value,
      productReference_comment: productRef.comment,
      productType: quoted('com.apple.product-type.app-extension'),
    },
    name,
  );

  // the app is built after it, and carries it
  const { rootObject } = project.hash.project;
  const proxy = put(
    'PBXContainerItemProxy',
    idFor(name, 'proxy'),
    { containerPortal: rootObject, containerPortal_comment: 'Project object', proxyType: 1, remoteGlobalIDString: native.value, remoteInfo: quoted(name) },
    'PBXContainerItemProxy',
  );
  const dependency = put(
    'PBXTargetDependency',
    idFor(name, 'dependency'),
    { target: native.value, target_comment: name, targetProxy: proxy.value, targetProxy_comment: proxy.comment },
    'PBXTargetDependency',
  );
  const embedded = buildFile(productRef, EMBED, { settings: { ATTRIBUTES: ['RemoveHeadersOnCopy'] } });

  return { group, productRef, native, dependency, embedded };
}

const withTargets = (config) =>
  withXcodeProject(config, (config) => {
    const project = config.modResults;
    const { objects, rootObject } = project.hash.project;
    const root = objects.PBXProject[rootObject];
    const app = objects.PBXNativeTarget[project.getFirstTarget().uuid];
    // `prebuild` without --clean starts from a project that has them already. Every id is made from a
    // name, so making them again writes today's bundle id, version, team and files into the same objects
    const there = root.targets.some((t) => t.value === idFor(TARGETS[0].name, 'target'));
    const added = TARGETS.map((target) => addTarget(project, config, config.modRequest.projectRoot, target));
    if (there) return config;
    const mainGroup = objects.PBXGroup[root.mainGroup];
    const products = objects.PBXGroup[root.productRefGroup];
    root.attributes ??= {};
    root.attributes.TargetAttributes ??= {};
    app.dependencies ??= [];
    for (const { group, productRef, native, dependency } of added) {
      mainGroup.children.push(group);
      products.children.push(productRef);
      root.targets.push(native);
      root.attributes.TargetAttributes[native.value] = { CreatedOnToolsVersion: '16.0', ProvisioningStyle: 'Automatic' };
      app.dependencies.push(dependency);
    }

    const embed = idFor('app', EMBED);
    objects.PBXCopyFilesBuildPhase ??= {};
    objects.PBXCopyFilesBuildPhase[embed] = {
      isa: 'PBXCopyFilesBuildPhase',
      buildActionMask: 2147483647,
      dstPath: '""',
      // 13 is the app's PlugIns folder
      dstSubfolderSpec: 13,
      files: added.map((a) => a.embedded),
      name: quoted(EMBED),
      runOnlyForDeploymentPostprocessing: 0,
    };
    objects.PBXCopyFilesBuildPhase[`${embed}_comment`] = EMBED;
    // right after the app's resources: behind the scripts that follow, Xcode finds a cycle in the build
    const after = app.buildPhases.findIndex((p) => p.comment === 'Resources');
    if (after < 0) throw new Error('with-ios-extensions: the app target has no Resources phase');
    app.buildPhases.splice(after + 1, 0, { value: embed, comment: EMBED });
    return config;
  });

// ── the app's own side ───────────────────────────────────────────────────────

const withAppGroup = (config) => {
  config = withEntitlementsPlist(config, (config) => {
    // only this one: a project made earlier under another id still lists that one's
    config.modResults[GROUPS] = [groupOf(config)];
    // Reminders are set on the phone itself. Without this, no server push, and an Apple account that costs nothing can sign the app.
    delete config.modResults['aps-environment'];
    return config;
  });
  return withInfoPlist(config, (config) => {
    // where modules/prisms-native/ios/SharedInbox.swift looks for it
    config.modResults.PrismsAppGroup = groupOf(config);
    return config;
  });
};

/**
 * React Native 0.79 comes with a copy of fmt that Xcode 26.4 and later refuse to
 * compile as C++20 (github.com/fmtlib/fmt/issues/4740). As C++17 it is fine, and
 * nothing else has to change. Drop this with React Native 0.85.
 */
const FMT = `    installer.pods_project.targets.select { |target| target.name == 'fmt' }.each do |target|
      target.build_configurations.each { |c| c.build_settings['CLANG_CXX_LANGUAGE_STANDARD'] = 'c++17' }
    end
`;
const withOlderFmt = (config) =>
  withPodfile(config, (config) => {
    const podfile = config.modResults.contents;
    // `prebuild` without --clean starts from a Podfile that has it already
    if (podfile.includes(FMT)) return config;
    const own = /react_native_post_install\([\s\S]*?\n    \)\n/.exec(podfile);
    if (!own) throw new Error('with-ios-extensions: the Podfile has no react_native_post_install to add to');
    // after React Native's own step, which sets the same thing for every pod
    const at = own.index + own[0].length;
    config.modResults.contents = `${podfile.slice(0, at)}\n${FMT}${podfile.slice(at)}`;
    return config;
  });

/**
 * An app's id belongs to one Apple account in the whole world. To sign Prisms with
 * another one, build it under an id of your own:
 *
 *   PRISMS_IOS_BUNDLE_ID=net.example.prisms PRISMS_IOS_TEAM=ABCDE12345 npx expo prebuild …
 */
const withOwnId = (config) => {
  const { PRISMS_IOS_BUNDLE_ID: id, PRISMS_IOS_TEAM: team } = process.env;
  config.ios = { ...config.ios, ...(id && { bundleIdentifier: id }), ...(team && { appleTeamId: team }) };
  return config;
};

module.exports = (config) => withOlderFmt(withAppGroup(withTargets(withFiles(withOwnId(config)))));
module.exports.TARGETS = TARGETS;
