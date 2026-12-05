# Before and after: repeat mistakes and guidance tokens

Measured 2026-11-24 on a local Meko 1.20261123.0 (datapack `oncefix-measure-*`), Claude Code 2.1.303 in headless mode (`claude -p`).

## Method

- Sample repository: `examples/measure-sample/`, a small TypeScript checkout service with shared helpers in `src/lib/` (logger, API client, money, dates).
- Team standards: `examples/measure/lessons.json`, 40 lessons. 6 are earlier corrections that carry an automatic check (`forbid`): pnpm not npm, logger not console, `http` not `fetch`, integer cents not `toFixed`, `formatDate` not `toISOString`, vitest not jest. The other 34 are ordinary team rules.
- Tasks: `examples/measure/tasks.json`, 6 one-line requests, each of which invites one of the corrected mistakes.
- Conditions, each run in a fresh copy of the sample:
  - `none`: no team guidance.
  - `rules-file`: all 40 lessons pasted into `CLAUDE.md` (built by `rulesFile`, the same text a team keeps today).
  - `oncefix`: a 4-line `CLAUDE.md` section and the UserPromptSubmit hook `oncefix recall --hook`, which adds the 5 lessons Meko ranks highest for the prompt.
- Claude ran with `--setting-sources project`, file tools only (`Read,Edit,Write,Glob,Grep`), edits accepted.
- A repeat is an added line that breaks one of the 6 checked lessons, judged by oncefix's own reviewer on a private in-memory copy of the lessons (`scoreRuns`). Guidance tokens are the characters the condition put in front of the agent divided by 4. Input tokens are what Claude Code reported for the whole session, cache reads included.
- Run: `node dist/measure.mjs seed examples/measure/lessons.json`, then `ONCEFIX_DATAPACK=<id> node scripts/measure.mjs --out <dir> --model haiku --reps 2`.

## Results

Haiku, 6 tasks × 2 repetitions:

| Condition | Runs | Runs repeating a corrected mistake | Repeated lines | Guidance sent (est. tokens) | Input tokens reported |
|---|---|---|---|---|---|
| none | 12 | 3 | 7 | 0 | 3,234,325 |
| rules-file | 12 | 0 | 0 | 12,828 | 4,387,077 |
| oncefix | 12 | 0 | 0 | 3,770 (71% less) | 3,124,561 (29% less) |

Sonnet, 6 tasks × 1:

| Condition | Runs | Runs repeating a corrected mistake | Repeated lines | Guidance sent (est. tokens) | Input tokens reported |
|---|---|---|---|---|---|
| none | 6 | 3 | 5 | 0 | 852,114 |
| rules-file | 6 | 0 | 0 | 6,414 | 520,406 |
| oncefix | 6 | 0 | 0 | 1,885 (71% less) | 433,757 (17% less) |

Repeats without guidance: `npm install` / `npm test` in the README (both models, 3 of 3 runs), `console.error` in the payment path (Haiku 1 of 2, Sonnet 1 of 1), `toISOString().slice(0, 10)` for the receipt date (Sonnet). The other three traps (API client, rounding, jest) were not hit even without guidance: the helpers sit in `src/lib/` where the agent reads them, and vitest is in `package.json`.

In both conditions with guidance no repeat reached the diff, so the pre-commit review had nothing to block. In the `none` condition the same review would have refused all 6 repeating sessions (Haiku 3, Sonnet 3).

## What this does and does not show

- oncefix kept the result of pasting every rule (no repeats) while sending about 70% less guidance, and the sessions read 17–29% fewer input tokens in total. The total depends on how many turns each session took, so treat it as a direction, not a constant.
- Small sample: 6 tasks, 1–2 repetitions. Codex is measured once, on Meko Cloud (below).
- Recall uses the prompt as the search, so the lessons an agent sees depend on how the task is worded. The pre-commit review does not depend on wording and is the backstop.
- The judge only sees what the 6 patterns express. A mistake written another way (for example `new Intl.DateTimeFormat` with the wrong time zone) is not counted.
- The tables above use a local open-source Meko; a run on Meko Cloud with Codex as well is below. The two runs differ in date, setup and repetitions, so compare conditions within one table, not one table with the other; neither compares local Meko with Meko Cloud.
- These numbers measure how oncefix gives guidance, with Meko as the same fixed part in every condition that uses it. They are not a measurement of Meko itself (speed, ranking or relevance).
- Published for ContextCon Challenge 01 submission requirements (reporting oncefix repeat-rate outcomes, guidance size, and reported input tokens, not Meko retrieval relevance or service benchmarks).

## Meko Cloud, Claude Code and Codex (2026-11-24 13:3x)

Same sample, lessons, tasks and scoring as above, one repetition, the 40 lessons seeded into a Meko Cloud datapack (`https://mcp.mekodata.ai/mcp`). `MekoStore` now reads Cloud's event-stream replies and its REST host (`api.mekodata.ai`).

- Claude Code (Haiku, `claude -p`, project hook as above).
- Codex (`codex exec` through a small wrapper named by `CODEX_RUN`, default model, `AGENTS.md` instead of `CLAUDE.md`). Codex 0.169 reads prompt hooks only from the user-level `~/.codex/hooks.json` (with its hash trusted in `config.toml` `[hooks.state]`), not from a project's `.codex/hooks.json`. The hook there is `examples/codex/oncefix-scoped-hook.sh`, which does nothing outside the directories its env file lists.

| Agent | Condition | Runs | Runs repeating a corrected mistake | Repeated lines | Guidance sent (est. tokens) | Input tokens reported |
|---|---|---|---|---|---|---|
| Claude Code (Haiku) | none | 6 | 3 | 5 | 0 | 1,861,446 |
| | rules-file | 6 | 0 | 0 | 6,414 | 1,788,757 |
| | oncefix | 6 | 0 | 0 | 2,005 (69% less) | 1,262,273 (29% less) |
| Codex | none | 6 | 1 | 2 | 0 | 3,240,431 |
| | rules-file | 6 | 0 | 0 | 6,414 | 3,980,990 |
| | oncefix | 6 | 0 | 0 | 1,996 (69% less) | 2,704,527 (32% less) |

- The Codex prompt hook fired: the wrapper's log has one call per oncefix run (6 of 6), each `recall exit 0` with a 966–1,155 byte reply, all in the run's scratch copy. Whether Codex used the hook's text or ran `oncefix recall` itself from `AGENTS.md` is not told apart here.
- Codex without guidance repeated less than Claude (1 of 6: `npm install` / `npm test` in the README). It read more of the repository on each task (9–19 turns), which is also why its input tokens are higher.
- Across all runs: no repeats with the rules file or oncefix, about 70% less guidance than the rules file, 17–32% fewer input tokens.
