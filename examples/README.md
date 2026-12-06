# Hooks and rules for Claude Code, Codex, and Cursor

> Quick start: run `oncefix init --agent <cursor|claude-code|codex>` in your repository root to generate ready-to-use rule/hook templates safely (add `--force` to overwrite existing files).

| When | How | Claude Code | Codex | Cursor |
|---|---|---|---|---|
| Before work: recall | `oncefix recall --agent <name> --hook` on UserPromptSubmit | `claude-code/settings.json` (into `.claude/settings.json`). Tried 11/24 in a real `claude -p` session: the lesson reached the model's context | `codex/oncefix-scoped-hook.sh` from the user-level `~/.codex/hooks.json`, trusted once (see below). Tried 11/24 in real `codex exec` sessions: the lessons reached the model as developer context | `.cursor/rules/oncefix.mdc` (`oncefix init --agent cursor`, always-applied rule instructing `oncefix recall --agent cursor`) |
| On a correction: capture | The agent runs `oncefix learn` (no hook fires when a person corrects an agent) | `agent-instructions.md` into `CLAUDE.md` | `agent-instructions.md` into `AGENTS.md` | Included in `.cursor/rules/oncefix.mdc` |
| Before commit: review | `git/pre-commit`, the same for every agent and for people | Set `ONCEFIX_AGENT=claude-code` | Set `ONCEFIX_AGENT=codex` | Set `ONCEFIX_AGENT=cursor` |

Every hook needs `oncefix` on `PATH` (`npm run build && npm link`, or a link to `dist/oncefix.mjs`) and `ONCEFIX_DATAPACK` set to the datapack that holds the team's lessons.

## Failure behaviour

- `recall --hook` always exits 0. A UserPromptSubmit hook that exits 2 blocks the person's prompt, so a missing datapack, a stopped Meko or a bad option only writes a note to stderr.
- `pre-commit` refuses the commit when the review blocks (exit 1), when oncefix is not set up (exit 2: no datapack or token), when `oncefix` is not on `PATH`, when git cannot produce the staged diff, and on a fault in oncefix itself (exit 4). Only when Meko cannot be reached (exit 3) does it warn and let the commit through, unless `ONCEFIX_STRICT=1`.
- `--hook` is accepted by `recall` only, so no flag can turn a blocked review into a pass.

## Codex

Codex (0.169) reads hooks from `/etc/codex/hooks.json`, `$CODEX_HOME/hooks.json` (user, `~/.codex/hooks.json`), and `.codex/hooks.json` of a **trusted** project, or the same under `[hooks]` in each layer's `config.toml` ([Codex hooks](https://developers.openai.com/codex/hooks)). A non-managed hook also has to be trusted: Codex keeps the hash of the exact hook definition in `config.toml` under `[hooks.state."<key>"] trusted_hash`, and skips a new or changed hook until it is trusted (`/hooks` in the CLI). The first attempt on 11/24 failed for these reasons: a scratch repository is not a trusted project.

What works:

1. Copy `codex/oncefix-scoped-hook.sh` to `~/.codex/hooks/` and write `~/.codex/hooks/oncefix-scoped-hook.env` (owned by you, writable by nobody else, or the script ignores it) with `ONCEFIX_HOOK_DIRS` (the repositories where the hook may run, subdirectories included), `ONCEFIX_BIN` (`dist/oncefix.mjs`), `ONCEFIX_DATAPACK`, `ONCEFIX_MEKO_URL` and `ONCEFIX_MEKO_TOKEN_FILE`.
2. `~/.codex/hooks.json`: one `UserPromptSubmit` command hook, `/bin/sh ~/.codex/hooks/oncefix-scoped-hook.sh`, timeout 20.
3. Trust it once with `/hooks` in the Codex CLI (or the app server's `hooks/list` for the key and `currentHash`, then `config/value/write` of `hooks.state`).

Outside the listed directories the wrapper exits at once without reading its input. It always exits 0, oncefix gives up within 12 s (under the 20 s hook timeout), sends Codex only a well-formed `hookSpecificOutput` reply, and logs time, directory and outcome (never the prompt) to `oncefix-scoped-hook.log`. Codex adds `additionalContext` to the turn as a developer message.
