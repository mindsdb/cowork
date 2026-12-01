#!/usr/bin/env bash
# Run after npm ci and COWORK_ENV=staging npm run sync:ios.
set -euo pipefail
cd "$(dirname "$0")/.."

output=${SIMULATOR_OUTPUT_DIR:-"${TMPDIR:-/tmp}/cowork-ios-smoke"}
mkdir -p "$output"
# Xcode embeds the simulator app identity during signing. Keychain session
# storage fails with errSecMissingEntitlement if signing is disabled.
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release \
  -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$output/DerivedData" build
bundle=ai.mindshub.cowork
app="$output/DerivedData/Build/Products/Release-iphonesimulator/App.app"
# Simulator entitlements live in each architecture's Mach-O section.
# segedit requires a thin binary, so check each slice of a universal build.
architectures=$(xcrun lipo -archs "$app/App")
for arch in $architectures; do
  binary="$app/App"
  if [[ "$architectures" == *" "* ]]; then
    binary="$output/App-$arch"
    xcrun lipo "$app/App" -thin "$arch" -output "$binary"
  fi
  entitlements="$output/simulator-entitlements-$arch.plist"
  xcrun segedit "$binary" -extract __TEXT __entitlements "$entitlements"
  app_id=$(plutil -extract application-identifier raw "$entitlements")
  if [[ "$app_id" != *."$bundle" ]]; then
    echo "Missing Cowork simulator application identifier for Keychain access ($arch)" >&2
    exit 1
  fi
done
