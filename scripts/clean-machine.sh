#!/bin/sh
# One-command install on a clean machine, then ping through all three agents' configs,
# the quickstart's other commands, then one-command uninstall. It uses only <work dir>: its own HOME and npm prefix.
#   scripts/clean-machine.sh <full path to changehop-0.2.1.tgz, or changehop> <full path to scripts/ping-configs.mjs> <new work dir>
# Linux, in Docker:
#   npm pack && docker run --rm -v "$PWD":/src:ro node:22 /src/scripts/clean-machine.sh /src/changehop-0.2.1.tgz /src/scripts/ping-configs.mjs /tmp/w
set -e
TGZ="$1"; PING="$2"; W="$3"
export HOME="$W/home" npm_config_prefix="$W/prefix" npm_config_cache="$W/npm-cache"
mkdir -p "$HOME" "$npm_config_prefix"
export PATH="$npm_config_prefix/bin:$PATH"
echo "== install: npm install -g $(basename "$TGZ")"
npm install -g "$TGZ" --no-audit --no-fund --loglevel=error
command -v changehop
echo "== set up a project"
mkdir -p "$W/proj" && cd "$W/proj"
git init -q -b main && git -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m first
changehop init | sed -n '1,3p'
echo "== ping through each agent's config"
node "$PING" "$W/proj" "$npm_config_prefix/lib/node_modules/changehop/node_modules/@modelcontextprotocol/sdk/dist/esm"
pty() { script -q -c "$1" /dev/null 2>/dev/null || script -q /dev/null sh -c "$1"; } # GNU script, then BSD's
echo "== the questions, answered with Enter"
(sleep 3; echo; sleep 1; echo; sleep 1; echo; sleep 4) | pty "changehop init --guided" | sed -n '/^Setting up/p;/^Done/p'
echo "== the quickstart's other commands"
changehop memory brief | sed -n 1p
changehop pending | sed -n 1p
changehop --version
code=0; changehop doctor >"$W/doctor.txt" || code=$?
echo "doctor: exit $code (2: hooks have not run yet)"; grep -A1 '✗' "$W/doctor.txt" || true
echo "== uninstall"
(sleep 3; echo y; sleep 3; echo y; sleep 10) | script -q -c "changehop uninstall" /dev/null 2>/dev/null </dev/stdin || (sleep 3; echo y; sleep 3; echo y; sleep 10) | script -q /dev/null changehop uninstall
echo "== left over"
echo "prefix bin: [$(ls -A "$npm_config_prefix/bin" 2>/dev/null)]"
echo "prefix modules: [$(ls -A "$npm_config_prefix/lib/node_modules" 2>/dev/null)]"
echo "git status --ignored: [$(git status --porcelain --ignored)]"
echo "home: [$(ls -A "$HOME")]"
