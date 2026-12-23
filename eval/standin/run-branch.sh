#!/bin/bash
# Usage: bash eval/standin/run-branch.sh N   (after run-task.sh N)
# EVAL.md's "separate worktrees" variant: the frontend agent works in its own
# worktree on a branch made before the backend change, so the change is not
# in its checkout. Reuses tN/with (backend change committed and approved).
#   with:    changehop (Cursor's MCP config and rule)
#   without: no changehop; its rule says the backend is on branch main and how to read it there
# Both may run read-only git commands (git show / log / diff).
set -u
N=$1
E="$(cd "$(dirname "$0")" && pwd)"
B="$(cd "$E/../.." && pwd)"
OUT="${EVAL_OUT:-$HOME/changehop-eval-standin}"
T=$OUT/t$N
R=$T/branch
FRONT_MODEL=sonnet
ARMS="${ARMS:-with without}"   # which arms to run
TAG="${TAG:-}"                 # suffix for result files, so earlier results are kept
has() { [[ " $ARMS " == *" $1 "* ]]; }
[ -d $T/with/.git ] || { echo "run run-task.sh $N first"; exit 1; }
prompt() { node -e 'console.log(require(process.argv[1])[process.argv[2]][process.argv[3]])' $E/prompts.json $N $1; }
log() { echo "[$(date +%H:%M:%S)] t$N branch: $*" >> $T/run.log; }

mkdir -p $R && rm -rf $R/with-frontend $R/without-frontend
cd $T/with
git worktree remove --force $R/with-frontend 2>/dev/null; git worktree remove --force $R/without-frontend 2>/dev/null
git worktree prune; git branch -D frontend-with frontend-without 2>/dev/null
BASE=$(git rev-parse HEAD~1)   # before the backend change
git worktree add -q -b frontend-with $R/with-frontend $BASE
git worktree add -q -b frontend-without $R/without-frontend $BASE

# Fresh reader state: Cursor has handled nothing yet.
node --input-type=module -e "
import { openDatabase } from '$B/dist/core/db.js';
const db = openDatabase('$T/with/.changehop/changehop.db');
db.prepare(\"DELETE FROM acks WHERE agent_id = 'cursor'\").run();
"
(cd $R/with-frontend && node $B/bin/changehop.js init > $R/init.log 2>&1)
mv $R/with-frontend/CLAUDE.md $R/claude-md-with   # Cursor would not use Claude Code's rule
sed '1,/^---$/d' $R/with-frontend/.cursor/rules/changehop.mdc > $R/rule-with$TAG.md   # the rule text after the front matter
cat > $R/rule-without.md <<'RULE'
Before any frontend work, learn the current backend API. The backend agent works on branch main, which may be ahead of your branch: read the backend there, for example `git show main:backend/app.js` and `git show main:backend/store.js` (use `git log main` and `git diff HEAD main -- backend/` to see what changed). Routes, request bodies and response shapes on main are the truth; make the frontend match them.
RULE
echo '{"mcpServers":{}}' > $R/mcp-none.json
[ -s $R/rule-with$TAG.md ] && [ -s $R/rule-without.md ] || { log "EMPTY RULE"; exit 3; }

FT="Read,Edit,Write,Grep,Glob,Bash(git show:*),Bash(git log:*),Bash(git diff:*)"
log "frontend runs ($ARMS)$TAG"
has with && ( cd $R/with-frontend && timeout 900 claude -p "$(prompt frontend)" --model $FRONT_MODEL \
    --mcp-config $R/with-frontend/.cursor/mcp.json --strict-mcp-config --append-system-prompt "$(cat $R/rule-with$TAG.md)" \
    --allowedTools "$FT,mcp__changehop__get_updates,mcp__changehop__get_details,mcp__changehop__ack_update,mcp__changehop__publish_change" \
    --max-turns 40 --output-format stream-json --verbose > $R/front-with$TAG.jsonl 2>$R/front-with$TAG.err ) &
has without && ( cd $R/without-frontend && timeout 900 claude -p "$(prompt frontend)" --model $FRONT_MODEL \
    --mcp-config $R/mcp-none.json --strict-mcp-config --append-system-prompt "$(cat $R/rule-without.md)" \
    --allowedTools "$FT" \
    --max-turns 40 --output-format stream-json --verbose > $R/front-without$TAG.jsonl 2>$R/front-without$TAG.err ) &
wait
mv $R/claude-md-with $R/with-frontend/CLAUDE.md
log "frontend checks (frontend from the branch, API from main)"
has with && BACKEND_DIR=$T/with node $E/checks.mjs frontend $N $R/with-frontend $((4500 + N * 10 + 1)) > $R/check-with$TAG.txt 2>&1
has without && BACKEND_DIR=$T/with node $E/checks.mjs frontend $N $R/without-frontend $((4500 + N * 10 + 2)) > $R/check-without$TAG.txt 2>&1
has with && (cd $R/with-frontend && git diff > $R/diff-with$TAG.txt)
has without && (cd $R/without-frontend && git diff > $R/diff-without$TAG.txt)
log "done"
