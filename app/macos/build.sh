#!/bin/sh
# Builds build/changehop.app (build/debug/changehop.app for a debug build), signed for this computer only. It uses this
# repository's changehop, so run `npm run build` in the repository first.
# Usage: ./build.sh [debug]
set -e
cd "$(dirname "$0")"
config=${1:-release}
repo=$(cd ../.. && pwd)
[ -f "$repo/dist/app/serve.js" ] || { echo "Run npm run build in $repo first." >&2; exit 1; }
env -u SDKROOT xcrun --sdk macosx swift build -c "$config" --product Changehop
bin=$(env -u SDKROOT xcrun --sdk macosx swift build -c "$config" --show-bin-path)
app=build/changehop.app
[ "$config" = release ] || app=build/$config/changehop.app
rm -rf "$app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
cp "$bin/Changehop" "$app/Contents/MacOS/changehop"
cp Info.plist "$app/Contents/Info.plist"
cp AppIcon.icns "$app/Contents/Resources/"
plutil -insert ChangehopDevelopmentCore -string "$repo/bin/changehop.js" "$app/Contents/Info.plist"
codesign --force --sign - "$app"
echo "Built $PWD/$app"
