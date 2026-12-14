#!/usr/bin/env bash
# Builds GridWatch.app with its desktop widget inside, signed ad hoc, and packs the .dmg.
# Runs on GitHub's macOS runners (release.yml, mac.yml). Usage: scripts/build-mac.sh <version>
set -euo pipefail
VERSION="${1:?version}"
cd "$(dirname "$0")/.."

pnpm build
# 1. The Electron app, signed ad hoc by electron-builder.
pnpm exec electron-builder --mac dir --universal --publish never -c.extraMetadata.version="$VERSION"
APP="$(ls -d release/mac-universal*/GridWatch.app | head -1)"

# 2. The widget extension (Swift), built unsigned for both chips.
command -v xcodegen >/dev/null || brew install xcodegen
(
  cd widget
  xcodegen generate
  xcodebuild -project GridWatchWidget.xcodeproj -target GridWatchWidget -configuration Release \
    ARCHS="arm64 x86_64" ONLY_ACTIVE_ARCH=NO CODE_SIGNING_ALLOWED=NO \
    MARKETING_VERSION="${VERSION%%-*}" SYMROOT="$PWD/build" build
)
mkdir -p "$APP/Contents/PlugIns"
rm -rf "$APP/Contents/PlugIns/GridWatchWidget.appex"
cp -R widget/build/Release/GridWatchWidget.appex "$APP/Contents/PlugIns/"

# 3. Sign the widget (sandboxed, may only read GridWatch's own folder), then re-seal the app.
codesign --force --sign - --entitlements widget/GridWatchWidget.entitlements \
  "$APP/Contents/PlugIns/GridWatchWidget.appex"
codesign --force --sign - "$APP"
codesign --verify --deep --strict --verbose=2 "$APP"
codesign -d --entitlements - "$APP/Contents/PlugIns/GridWatchWidget.appex"

# 4. The .dmg from that app (hdiutil, so nothing re-signs it): the app and an Applications shortcut.
STAGE="$(mktemp -d)"
cp -R "$APP" "$STAGE/"
ln -s /Applications "$STAGE/Applications"
hdiutil create -volname GridWatch -srcfolder "$STAGE" -ov -format UDZO "release/GridWatch-${VERSION}-mac.dmg"
ls -la release/*.dmg
