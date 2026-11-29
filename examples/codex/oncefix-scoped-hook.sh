#!/bin/sh
# Codex UserPromptSubmit hook for oncefix, safe to install for a whole user (~/.codex/hooks.json):
# - outside the directories in ONCEFIX_HOOK_DIRS it exits at once, before reading anything, so other projects never see it;
# - it always exits 0 and passes on only a well-formed reply, so it can never block or garble a prompt;
# - oncefix gives up within 12 s, under the hook's 20 s timeout.
# Settings come from the environment, else from the env file next to this script (oncefix-scoped-hook.env), which must
# belong to this user, be writable by nobody else and not be a link:
#   ONCEFIX_HOOK_DIRS     colon-separated directories where the hook runs, subdirectories included (real paths)
#   ONCEFIX_BIN           the bundled oncefix (dist/oncefix.mjs)
#   ONCEFIX_DATAPACK, ONCEFIX_MEKO_URL, ONCEFIX_MEKO_TOKEN_FILE   as for oncefix itself
# Each call in scope is logged (time, directory, exit code; never the prompt) to oncefix-scoped-hook.log next to this script.
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P) || exit 0
dir=$(pwd -P) || exit 0
log="$here/oncefix-scoped-hook.log"

env_file="$here/oncefix-scoped-hook.env"
if [ -f "$env_file" ] && [ ! -h "$env_file" ] && [ -O "$env_file" ] && [ -z "$(find "$env_file" -perm -022 2>/dev/null)" ]; then
  # Only fill what the environment does not already say. Values are taken literally, never run.
  while IFS='=' read -r name value || [ -n "$name" ]; do
    value=$(printf '%s' "$value" | tr -d '\r')
    case "$value" in \"*\") value=${value#\"}; value=${value%\"} ;; esac
    case "$name" in
      ONCEFIX_HOOK_DIRS|ONCEFIX_BIN|ONCEFIX_DATAPACK|ONCEFIX_MEKO_URL|ONCEFIX_MEKO_TOKEN_FILE)
        eval "current=\${$name:-}"
        [ -z "$current" ] && export "$name=$value" ;;
    esac
  done < "$env_file"
fi

inside=no
set -f
old_ifs=$IFS
IFS=:
for prefix in ${ONCEFIX_HOOK_DIRS:-}; do
  prefix=${prefix%/}
  [ -n "$prefix" ] || continue
  case "$dir/" in "$prefix"/*) inside=yes ;; esac
done
IFS=$old_ifs
set +f
[ "$inside" = yes ] || exit 0

# Keep the log small: past 1 MB it moves to .log.1, so a run in progress can still find its lines.
[ -f "$log" ] && [ "$(wc -c < "$log" 2>/dev/null || echo 0)" -gt 1048576 ] && mv -f "$log" "$log.1"
stamp() { date '+%Y-%m-%dT%H:%M:%S%z'; }
node=$(command -v node || echo /opt/homebrew/bin/node)
if [ ! -x "$node" ] || [ ! -r "${ONCEFIX_BIN:-}" ]; then
  printf '%s %s skipped: node or ONCEFIX_BIN missing\n' "$(stamp)" "$dir" >> "$log" 2>/dev/null
  exit 0
fi
# oncefix reads the hook's JSON from this script's stdin itself, with its own deadline. Its stderr carries no prompt.
out=$("$node" "$ONCEFIX_BIN" recall --agent codex --hook 2>>"$log")
code=$?
printf '%s %s recall exit %s, %s bytes\n' "$(stamp)" "$dir" "$code" "${#out}" >> "$log" 2>/dev/null
case "$out" in '{"hookSpecificOutput":'*) printf '%s\n' "$out" ;; esac
exit 0
