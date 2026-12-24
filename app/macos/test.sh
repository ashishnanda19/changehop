#!/bin/sh
# The app's tests, against the real core. Run `npm run build` in the repository first.
cd "$(dirname "$0")" && exec env -u SDKROOT xcrun --sdk macosx swift test "$@"
