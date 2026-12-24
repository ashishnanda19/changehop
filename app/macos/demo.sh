#!/bin/sh
# Tries the app on a made-up project, apart from your own projects and settings.
# Usage: ./demo.sh                  make ~/changehop-mac-demo if it is not there, and open the app on it
#        ./demo.sh pending          run any changehop command in that project
# Delete ~/changehop-mac-demo when you are done with it.
set -e
here=$(cd "$(dirname "$0")" && pwd)
demo=${CHANGEHOP_DEMO:-$HOME/changehop-mac-demo}
export CHANGEHOP_KEYS_DIR="$demo/keys" CHANGEHOP_STATE_DIR="$demo/state"
if [ $# -gt 0 ]; then
  [ -d "$demo/shop-demo/.changehop" ] || { echo "Run $here/demo.sh first: it makes the demo project." >&2; exit 1; }
  cd "$demo/shop-demo" && exec node "$here/../../bin/changehop.js" "$@"
fi
[ -d "$here/build/changehop.app" ] || { echo "Run $here/build.sh first: it builds the app." >&2; exit 1; }
if [ ! -e "$demo" ]; then
  node --no-warnings "$here/Tests/seed.mjs" "$demo/shop-demo" tour
  echo "Made $demo"
fi
open -n --env CHANGEHOP_KEYS_DIR="$CHANGEHOP_KEYS_DIR" --env CHANGEHOP_STATE_DIR="$CHANGEHOP_STATE_DIR" "$here/build/changehop.app"
echo "Opened changehop on $demo/shop-demo"
