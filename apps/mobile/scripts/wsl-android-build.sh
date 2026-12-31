#!/usr/bin/env bash
# Builds the Android APK inside WSL — the Windows-native build cannot complete
# from this repo location (see ../README.md, "Building on Windows").
#
# Copies the given Windows checkout to ~/dev/prisms-android (ext4) and builds
# there. It is a file copy, not a git clone: a git worktree works too, and what
# is built is exactly what is on disk, uncommitted edits included.
#
# Usage: wsl-android-build.sh <checkout under /mnt/c> <debug|release> [abis] [out.apk] [key folder]
#
#   abis        comma-separated, or "default": x86_64 for debug (the emulator),
#               and for release what phones run (64-bit, and the 32-bit Android
#               of some budget ones), plus the emulator's, so that the very file
#               that ships can be tested on one.
#   key folder  release only: where the key it is signed with is kept. Made on
#               first use. Android only updates an app with one signed by the
#               same key, so keep it, and keep it out of the repo. Without a
#               folder the app is signed with the public debug key.
#
# PRISMS_OFFLINE=1 builds from what earlier builds downloaded, without asking the
# network for anything.
set -euo pipefail

USAGE="usage: wsl-android-build.sh <checkout> <debug|release> [abis] [out.apk] [key folder]"
SRC="${1:?$USAGE}"
VARIANT="${2:?$USAGE}"
case "$VARIANT" in
  debug) DEFAULT_ABIS=x86_64 ;;
  release) DEFAULT_ABIS=arm64-v8a,armeabi-v7a,x86_64 ;;
  *) echo "variant must be debug or release" >&2; exit 2 ;;
esac
ABIS="${3:-default}"
[ "$ABIS" = default ] && ABIS="$DEFAULT_ABIS"
OUT="${4:-}"
KEYS="${5:-}"
WORK=~/dev/prisms-android

# Self-contained: this script is launched with plain `bash -c`, which loads no
# profile, so nothing can be inherited from the login environment.
export ANDROID_HOME=/opt/android-sdk
export ANDROID_SDK_ROOT=/opt/android-sdk
export CI=1
# The first build downloads the NDK; dl.google.com times out under that load.
export GRADLE_OPTS="-Dorg.gradle.internal.http.socketTimeout=180000 -Dorg.gradle.internal.http.connectionTimeout=180000"

mkdir -p "$WORK"
# Only what the app needs: the other apps' node_modules and build output stay
# behind, and generated native projects are regenerated here.
rsync -a --delete \
  --exclude node_modules --exclude .git --exclude .turbo --exclude dist --exclude dev-dist \
  --exclude /apps/mobile/android --exclude /apps/mobile/ios --exclude .expo --exclude .cxx \
  --exclude '/apps/mobile/modules/*/android/build' \
  --exclude /.gated --exclude /docs --exclude /apps/web/e2e --exclude test-results --exclude playwright-report \
  "$SRC/" "$WORK/"

cd "$WORK"
echo "== install"
pnpm install --frozen-lockfile ${PRISMS_OFFLINE:+--offline} --filter @prisms/mobile...

cd apps/mobile
echo "== prebuild"
npx expo prebuild --platform android --no-install

cd android
echo "== gradle ($VARIANT, $ABIS)"
# The dev stack (Postgres, PowerSync) lives in this same VM. Every native module
# starts its own ninja, each with one compiler per core: unbounded, that fills
# the memory and the swap and takes the stack down with it. So every compiler
# goes through one gate that lets a few run at a time, and Gradle's own JVMs get
# a ceiling.
GATE="$HOME/bin/prisms-cc-gate"
mkdir -p "$HOME/bin"
cat > "$GATE" <<'GATE_EOF'
#!/usr/bin/env bash
while :; do
  for i in $(seq 1 "${PRISMS_CC_JOBS:-5}"); do
    exec 9>"/tmp/prisms-cc-$i.lock"
    if flock -n 9; then "$@"; exit $?; fi
  done
  sleep 0.15
done
GATE_EOF
chmod +x "$GATE"
export CMAKE_C_COMPILER_LAUNCHER="$GATE" CMAKE_CXX_COMPILER_LAUNCHER="$GATE"
if [ ! -e "$WORK/.gated" ]; then
  # native folders configured before the gate existed would go around it
  find "$WORK/node_modules" "$WORK/apps/mobile" -type d -name .cxx -prune -exec rm -rf {} + 2>/dev/null || true
  touch "$WORK/.gated"
fi
# Expo writes its list of native packages again only when a module's settings change, not
# when a package class is added. With an old list the app starts without the one that
# checks the computer's key (PrismsNativePackage), and then trusts no computer at all.
LIST="$WORK/apps/mobile/node_modules/expo/android/build/generated/expo/src/main/java/expo/modules/ExpoModulesPackageList.java"
rm -f "$LIST"
COMMON=(
  -PreactNativeArchitectures="$ABIS"
  --max-workers="${PRISMS_GRADLE_WORKERS:-4}"
  "-Dorg.gradle.jvmargs=-Xmx1792m -XX:MaxMetaspaceSize=640m"
  -Pkotlin.daemon.jvmargs=-Xmx1024m
  ${PRISMS_OFFLINE:+--offline}
)
if [ "$VARIANT" = "debug" ]; then
  nice -n 10 ./gradlew app:assembleDebug "${COMMON[@]}" -PreactNativeDevServerPort=8090
  APK=app/build/outputs/apk/debug/app-debug.apk
else
  nice -n 10 ./gradlew app:assembleRelease "${COMMON[@]}"
  APK=app/build/outputs/apk/release/app-release.apk
  if [ -n "$KEYS" ]; then
    echo "== sign"
    mkdir -p "$KEYS"
    if [ ! -s "$KEYS/prisms.keystore" ]; then
      (umask 077 && head -c 30 /dev/urandom | base64 | tr -d '/+=\n' > "$KEYS/prisms.keystore.password")
      keytool -genkeypair -keystore "$KEYS/prisms.keystore" -storetype PKCS12 -storepass:file "$KEYS/prisms.keystore.password" \
        -alias prisms -keyalg RSA -keysize 3072 -validity 36500 -dname "CN=Prisms"
    fi
    APKSIGNER="$(ls -d "$ANDROID_HOME"/build-tools/* | sort -V | tail -1)/apksigner"
    "$APKSIGNER" sign --ks "$KEYS/prisms.keystore" --ks-pass "file:$KEYS/prisms.keystore.password" --ks-key-alias prisms --out "${APK%.apk}-signed.apk" "$APK"
    APK="${APK%.apk}-signed.apk"
    "$APKSIGNER" verify --print-certs "$APK"
  fi
fi

if ! grep -q 'nativebits.PrismsNativePackage' "$LIST"; then
  echo "Expo left PrismsNativePackage out of $LIST: this app could not connect to a computer at home" >&2
  exit 1
fi

if [ -n "$OUT" ]; then
  cp "$APK" "$OUT"
  echo "APK copied to $OUT"
fi
ls -la "$APK"
echo "WSL_ANDROID_BUILD_OK $VARIANT"
