#!/usr/bin/env bash
# Builds the iPhone app. Only a Mac can: Xcode 16.4 or later, and CocoaPods.
# Without one, GitHub's do it (.github/workflows/ios.yml).
#
#   ios-build.sh simulator [folder]   Prisms.app, for the simulator
#   ios-build.sh device [folder]      Prisms.ipa, for an iPhone. It is not signed:
#                                     whatever puts it on the phone does that
#
# To run it on your own iPhone from a Mac, signed by Xcode, this is shorter:
#
#   rm -rf ios
#   PRISMS_IOS_BUNDLE_ID=<an id of your own> npx expo run:ios --device --configuration Release
#
# The Xcode project (apps/mobile/ios) is made anew every time, from app.json and
# plugins/with-ios-extensions.js: never edit it by hand.
set -euo pipefail

USAGE="usage: ios-build.sh <simulator|device> [folder]"
KIND="${1:?$USAGE}"
cd "$(dirname "$0")/.."
OUT="${2:-$PWD/.ios-build}"
mkdir -p "$OUT"
OUT="$(cd "$OUT" && pwd)"
DERIVED="$OUT/derived"

case "$KIND" in
  simulator) SDK=iphonesimulator PLATFORM='iOS Simulator' SIGNING=() ;;
  device) SDK=iphoneos PLATFORM=iOS SIGNING=(CODE_SIGNING_ALLOWED=NO) ;;
  *) echo "$USAGE" >&2; exit 2 ;;
esac

export CI=1 EXPO_NO_TELEMETRY=1
echo "== project"
rm -rf ios
npx expo prebuild --platform ios --no-install
node scripts/check-ios-project.mjs

echo "== pods"
(cd ios && pod install)

echo "== xcodebuild ($KIND)"
LOG="$OUT/$KIND.log"
if ! xcodebuild \
  -workspace ios/Prisms.xcworkspace -scheme Prisms -configuration Release \
  -sdk "$SDK" -destination "generic/platform=$PLATFORM" -derivedDataPath "$DERIVED" \
  ARCHS=arm64 COMPILER_INDEX_STORE_ENABLE=NO ${SIGNING[@]+"${SIGNING[@]}"} \
  build > "$LOG" 2>&1; then
  echo "The build failed. What it said about it ($LOG has all of it):" >&2
  grep -E "error:|fatal error|Undefined symbol|\*\* BUILD FAILED" "$LOG" | sort -u | head -60 >&2 || tail -60 "$LOG" >&2
  exit 1
fi

APP="$DERIVED/Build/Products/Release-$SDK/Prisms.app"
echo "== what is in it"
for part in main.jsbundle PlugIns/PrismsLive.appex PlugIns/PrismsShare.appex Inter_400Regular.ttf Inter_400Regular_Italic.ttf; do
  [ -e "$APP/$part" ] || { echo "the app was built without $part" >&2; exit 1; }
done

if [ "$KIND" = device ]; then
  STAGE="$(mktemp -d)"
  mkdir "$STAGE/Payload"
  cp -R "$APP" "$STAGE/Payload/"
  rm -f "$OUT/Prisms.ipa"
  (cd "$STAGE" && zip -qry "$OUT/Prisms.ipa" Payload)
  rm -rf "$STAGE"
  echo "$OUT/Prisms.ipa"
else
  rm -rf "$OUT/Prisms.app"
  cp -R "$APP" "$OUT/Prisms.app"
  echo "$OUT/Prisms.app"
fi
