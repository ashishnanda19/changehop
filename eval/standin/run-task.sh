#!/bin/bash
# Usage: bash eval/standin/run-task.sh N   (N = 1..5)
# One EVAL.md task, both arms, with Claude (`claude -p`) standing in for Cursor.
# Results go to $EVAL_OUT/tN (default ~/changehop-eval-standin/tN). Needs `npm run build` first.
set -u
N=$1
E="$(cd "$(dirname "$0")" && pwd)"
B="$(cd "$E/../.." && pwd)"
OUT="${EVAL_OUT:-$HOME/changehop-eval-standin}"
T=$OUT/t$N
FRONT_MODEL=sonnet
prompt() { node -e 'console.log(require(process.argv[1])[process.argv[2]][process.argv[3]])' $E/prompts.json $N $1; }
log() { echo "[$(date +%H:%M:%S)] t$N: $*" >> $T/run.log; }

if [ "${FRONTEND_ONLY:-}" = 1 ]; then
  # Rerun only the frontend arms on the backend change already made in $T/with.
  [ -d $T/with/.git ] || { echo "no $T/with to reuse"; exit 1; }
  cd $T/with && git checkout -q -- frontend && git clean -qfd frontend
  node --input-type=module -e "
import { openDatabase } from '$B/dist/core/db.js';
openDatabase('$T/with/.changehop/changehop.db').prepare(\"DELETE FROM acks WHERE agent_id = 'cursor'\").run();"
  node $B/bin/changehop.js init > /dev/null 2>&1   # refresh the rules to the current changehop
else
rm -rf $T && mkdir -p $T
log "create demo"
node $B/scripts/create-demo.js $T/with > $T/demo.log 2>&1 || { log "demo failed"; exit 1; }
cd $T/with
log "backend (Claude Code)"
timeout 900 claude -p "$(prompt backend)" \
  --allowedTools "Read,Edit,Write,Grep,Glob,mcp__changehop__ping,mcp__changehop__publish_change,mcp__changehop__get_updates,mcp__changehop__get_details,mcp__changehop__ack_update" \
  --max-turns 40 --output-format stream-json --verbose > $T/backend.jsonl 2>$T/backend.err
log "backend check"
node $E/checks.mjs backend $N $T/with $((4000 + N * 10)) > $T/backend-check.txt 2>&1
BC=$?
NO_COLOR=1 node $B/bin/changehop.js pending > $T/pending.txt 2>&1
NO_COLOR=1 node $B/bin/changehop.js log > $T/changehop-log-before.txt 2>&1
if [ $BC -ne 0 ]; then log "BACKEND CHECK FAILED"; exit 2; fi
git add backend && git -c user.name=eval -c user.email=eval@changehop.invalid commit -qm "t$N backend change"
node --input-type=module -e "
import { openDatabase } from '$B/dist/core/db.js';
import { approveChange, listPending } from '$B/dist/core/changes.js';
const db = openDatabase('$T/with/.changehop/changehop.db');
for (const c of listPending(db)) { approveChange(db, c.seq); console.log('approved', c.id); }
" > $T/approve.txt 2>&1
for id in $(grep -o 'c[0-9]*' $T/approve.txt); do NO_COLOR=1 node $B/bin/changehop.js show $id >> $T/show.txt 2>&1; done
fi

ARMS="${ARMS:-with without}"   # which arms to run
TAG="${TAG:-}"                 # suffix for result files, so earlier results are kept
has() { [[ " $ARMS " == *" $1 "* ]]; }
if has without; then
log "without copy"
rm -rf $T/without
git clone -q $T/with $T/without
cp -R $T/with/node_modules $T/without/node_modules
mkdir -p $T/without/.cursor/rules
cat > $T/without/.cursor/rules/explore-backend.mdc <<'RULE'
---
description: "Check the backend API before frontend work"
alwaysApply: true
---
Before any frontend work, read the backend code in backend/ to learn the current API: routes, request bodies and response shapes. The backend may have changed since the frontend was written; make the frontend match it.
RULE
# The rule text after the front matter (line 1 is "---", so this drops through the closing "---").
sed '1,/^---$/d' $T/without/.cursor/rules/explore-backend.mdc > $T/rule-without.md
[ -s $T/rule-without.md ] || { log "EMPTY RULE"; exit 3; }
fi
sed '1,/^---$/d' $T/with/.cursor/rules/changehop.mdc > $T/rule-with$TAG.md
[ -s $T/rule-with$TAG.md ] || { log "EMPTY RULE"; exit 3; }
echo '{"mcpServers":{}}' > $T/mcp-none.json
# Cursor would not use Claude Code's CLAUDE.md rule: hide it from the stand-in.
mv $T/with/CLAUDE.md $T/claude-md-with

FT="Read,Edit,Write,Grep,Glob"
log "frontend runs ($ARMS)$TAG"
has with && ( cd $T/with && timeout 900 claude -p "$(prompt frontend)" --model $FRONT_MODEL \
    --mcp-config $T/with/.cursor/mcp.json --strict-mcp-config --append-system-prompt "$(cat $T/rule-with$TAG.md)" \
    --allowedTools "$FT,mcp__changehop__get_updates,mcp__changehop__get_details,mcp__changehop__ack_update,mcp__changehop__publish_change" \
    --max-turns 40 --output-format stream-json --verbose > $T/front-with$TAG.jsonl 2>$T/front-with$TAG.err ) &
has without && ( cd $T/without && timeout 900 claude -p "$(prompt frontend)" --model $FRONT_MODEL \
    --mcp-config $T/mcp-none.json --strict-mcp-config --append-system-prompt "$(cat $T/rule-without.md)" \
    --allowedTools "$FT" \
    --max-turns 40 --output-format stream-json --verbose > $T/front-without$TAG.jsonl 2>$T/front-without$TAG.err ) &
wait
mv $T/claude-md-with $T/with/CLAUDE.md
log "frontend checks"
has with && node $E/checks.mjs frontend $N $T/with $((4000 + N * 10 + 1)) > $T/check-with$TAG.txt 2>&1
has without && node $E/checks.mjs frontend $N $T/without $((4000 + N * 10 + 2)) > $T/check-without$TAG.txt 2>&1
has with && (cd $T/with && git diff > $T/diff-with$TAG.txt)
has without && (cd $T/without && git diff > $T/diff-without$TAG.txt)
log "done"
