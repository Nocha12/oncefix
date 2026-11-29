#!/usr/bin/env bash
# The whole oncefix story on a real Meko datapack, three agents, about a minute.
# usage: ONCEFIX_DATAPACK=<id> ONCEFIX_MEKO_URL=https://mcp.mekodata.ai ONCEFIX_MEKO_TOKEN_FILE=<file> examples/demo/demo.sh
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
bundle="$here/../../dist/oncefix.mjs"
[ -f "$bundle" ] || { echo "Build oncefix first: npm install && npm run build" >&2; exit 2; }
oncefix="node $bundle"
step() { printf '\n\033[1m== %s\033[0m\n' "$*"; sleep "${DEMO_PAUSE:-1}"; }
show() { printf '$ %s\n' "$*"; }

step "1. A person corrects Claude Code once: use pnpm, not npm"
show 'oncefix learn --agent claude-code < correction-pnpm.json'
$oncefix learn --agent claude-code < "$here/correction-pnpm.json"

step "2. A person corrects Cursor once: dates go out in UTC"
show 'oncefix learn --agent cursor < correction-utc.json'
$oncefix learn --agent cursor < "$here/correction-utc.json"

step "3. Codex starts a task it was never told about: its prompt hook recalls the team's lessons"
show 'oncefix recall --agent codex --task "Add install steps for new contributors to docs/setup.md"'
$oncefix recall --agent codex --task "Add install steps for new contributors to docs/setup.md"

step "4. Codex's change repeats Claude Code's mistake anyway: the review blocks it and says why"
show 'git diff --cached | oncefix review --agent codex   # what the pre-commit hook runs; the demo feeds a saved diff'
codex_review="$($oncefix review --agent codex < "$here/codex-docs.diff")"; code=$?
printf '%s\n' "$codex_review"; echo "exit $code"
codex_trace="$(printf '%s\n' "$codex_review" | sed -n 's/^Trace: Meko conversation \([0-9a-f-]*\).*/\1/p')"

step "5. Claude Code formats a date in local time: blocked by the lesson Cursor learned"
show 'git diff --cached | oncefix review --agent claude-code   # a saved diff'
$oncefix review --agent claude-code < "$here/claude-date.diff"; echo "exit $?"

step "6. The fixed change passes"
show 'git diff --cached | oncefix review --agent codex   # a saved diff'
$oncefix review --agent codex < "$here/codex-docs-fixed.diff"; echo "exit $?"

# Meko writes conversation turns in the background; give the last reviews a moment to land.
sleep "${DEMO_SETTLE:-8}"

step "7. Which agent's correction saved which other agent (read back from the review traces in Meko)"
show 'oncefix report --agent team-lead'
$oncefix report --agent team-lead

step "8. What the team has not taught yet (Meko Self-learning)"
show 'oncefix gaps --agent team-lead'
$oncefix gaps --agent team-lead

if [ -n "$codex_trace" ]; then
  step "9. Inside Meko: the lessons as shared memories, and the decision trace of Codex's blocked review"
  show "node examples/demo/inside-meko.mjs codex $codex_trace"
  node "$here/inside-meko.mjs" codex "$codex_trace"
fi
