#!/bin/sh
# Builds changehop.app, signed for no one ("ad hoc").
# Usage: ./build.sh          build/changehop.app, for this computer: it uses this repository's changehop,
#                            so run `npm run build` in the repository first
#        ./build.sh debug    the same in build/debug/, as a debug build
#        ./build.sh package  build/changehop-<version>.dmg, to give to others: Apple silicon and Intel,
#                            and it finds or installs changehop by itself. It writes the image's checksum into
#                            package.json, for the app's update button: run it before `npm pack`
set -e
cd "$(dirname "$0")"
kind=${1:-release}
repo=$(cd ../.. && pwd)
version=$(plutil -extract version raw -o - "$repo/package.json")
case $kind in
  release) config=release app=build/changehop.app arch= ;;
  debug) config=debug app=build/debug/changehop.app arch= ;;
  package) config=release app=build/package/changehop.app arch="--arch arm64 --arch x86_64" ;;
  *) echo "Usage: ./build.sh [debug | package]" >&2; exit 1 ;;
esac
[ "$kind" = package ] || [ -f "$repo/dist/app/serve.js" ] || { echo "Run npm run build in $repo first." >&2; exit 1; }
swift() { env -u SDKROOT xcrun --sdk macosx swift build -c "$config" $arch "$@"; }
swift --product Changehop
bin=$(swift --show-bin-path)
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$bin/Changehop" "$app/Contents/MacOS/changehop"
cp Info.plist "$app/Contents/Info.plist"
cp AppIcon.icns "$app/Contents/Resources/"
# The agents' logos are the website's.
for agent in claude-code antigravity cursor codex; do cp "$repo/site/src/logos/$agent.svg" "$app/Contents/Resources/agent-$agent.svg"; done
# The app and the npm package have one version: the app installs the changehop it was built with.
plutil -replace CFBundleShortVersionString -string "$version" "$app/Contents/Info.plist"
if [ "$kind" != package ]; then
  plutil -insert ChangehopDevelopmentCore -string "$repo/bin/changehop.js" "$app/Contents/Info.plist"
  codesign --force --sign - "$app"
  echo "Built $PWD/$app"
  exit
fi
# Names of folders on this computer do not belong in it.
strip -S -x "$app/Contents/MacOS/changehop"
codesign --force --sign - "$app"
codesign --verify --strict "$app"
if grep -rqF "$HOME" "$app"; then echo "The app names a folder of this computer:" >&2; strings -a - "$app/Contents/MacOS/changehop" | grep -F "$HOME" | head -3 >&2; exit 1; fi
dmg=build/changehop-$version.dmg
ln -sfn /Applications build/package/Applications
rm -f "$dmg"
hdiutil create -quiet -volname "changehop $version" -srcfolder build/package -format UDZO "$dmg"
echo "Built $PWD/$dmg ($(lipo -archs "$app/Contents/MacOS/changehop"))"
sha256=$(shasum -a 256 "$dmg" | awk '{ print $1 }')
echo "sha256 $sha256"
# npm hands this on, and the app compares what it downloads with it.
node -e '
const { readFileSync, writeFileSync } = require("node:fs");
const [file, version, sha256, bytes] = process.argv.slice(1);
const pkg = JSON.parse(readFileSync(file, "utf8"));
pkg.macApp = { version, sha256, bytes: Number(bytes) };
writeFileSync(file, JSON.stringify(pkg, null, 2) + "\n");
' "$repo/package.json" "$version" "$sha256" "$(stat -f %z "$dmg")"
echo "Written into package.json. Publish this very image."
