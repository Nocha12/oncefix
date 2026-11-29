# oncefix lines for CLAUDE.md (Claude Code) or AGENTS.md (Codex)

Paste the section below into the project's instruction file. Replace `<agent>` with `claude-code` or `codex`.
No hook fires when a person corrects an agent, so capture is an instruction the agent follows; recall and review are hooks.

---

## Team lessons (oncefix)

- Before you start a task, team lessons that apply may already be in your context under "Team lessons that may apply to this task (oncefix)". Follow them. If they are missing, run `oncefix recall --agent <agent> --task "<the task in one line>"`.
- When a person corrects something you wrote and you have fixed it, save the lesson so other agents do not repeat it:

  ```sh
  cat <<'JSON' | oncefix learn --agent <agent> --dry-run
  {"rule": "Install packages with pnpm, never npm",
   "why": "npm rewrote the lockfile and CI broke",
   "path": "docs/setup.md",
   "before": "Run npm install first.",
   "after": "Run pnpm install first."}
  JSON
  ```

  `rule` and `why` are the person's words, in one line each. `before` is the line you wrote, `after` the fixed line. Add `"scope": ["docs/**/*.md"]` when the lesson covers more than this file. Show the dry run to the person; run it again without `--dry-run` once they agree.
  If oncefix says "nothing saved", it lists why (for example a pattern that would also block the fix). Fix the JSON; do not save a weaker lesson to get past it.
- The git pre-commit hook runs `oncefix review`. If it refuses the commit, fix the lines it names. Do not commit with `--no-verify` unless a person says so.
