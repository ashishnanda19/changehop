#!/bin/sh
set -e
cd "$(dirname "$0")/.."
work=$(mktemp -d)
mkdir "$work/AppIcon.iconset"
env -u SDKROOT xcrun --sdk macosx swiftc -target "$(uname -m)-apple-macosx14.0" Sources/Changehop/Logo.swift Sources/Changehop/LogoShapes.swift Sources/Changehop/Theme.swift Tools/icon/main.swift -o "$work/icon"
"$work/icon" "$work/AppIcon.iconset"
iconutil -c icns "$work/AppIcon.iconset" -o AppIcon.icns
echo "Wrote $PWD/AppIcon.icns"
