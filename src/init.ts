import { randomBytes } from "node:crypto";
import { lstatSync, mkdirSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const SUPPORTED_INIT_AGENTS = ["cursor", "claude-code", "codex"] as const;
export type InitAgent = (typeof SUPPORTED_INIT_AGENTS)[number];

export interface InitFile {
  /** Path relative to the target repository root. */
  relPath: string;
  content: string;
}

export type InitOutcome =
  | {
      ok: true;
      agent: InitAgent;
      dir: string;
      written: string[];
      nextSteps: string[];
    }
  | {
      ok: false;
      reason: "conflict";
      existing: string[];
    }
  | {
      ok: false;
      reason: "invalid-dir" | "fs-error";
      message: string;
    };

export const isInitAgent = (value: string): value is InitAgent =>
  (SUPPORTED_INIT_AGENTS as readonly string[]).includes(value);

const AGENT_INSTRUCTIONS_SECTION = (agent: InitAgent) => `## Team lessons (oncefix)

- Before starting a task, recall team lessons if they are not already in context:
  \`oncefix recall --agent ${agent} --task '<one-line task summary>'\`
- When a person corrects something you wrote and you have fixed it, propose a reusable lesson with \`--dry-run\` (use single quotes around code snippets so the shell does not expand \`$vars\` or backticks; for lines starting with \`-\`, pass \`--before='...'\` or pipe JSON on stdin):
  \`\`\`sh
  oncefix learn --agent ${agent} --dry-run \\
    --rule '<the rule in one line>' \\
    --why '<why it matters>' \\
    --path '<corrected/file/path>' \\
    --before '<line before the fix>' \\
    --after '<line after the fix>'
  \`\`\`
  Add repeatable \`--scope '<glob>'\` when the lesson applies beyond that single file. Show the dry run to the person; run it again without \`--dry-run\` once they confirm.
- The git pre-commit hook runs \`oncefix review\`. Fix any blocked lines rather than passing \`--no-verify\`.
`;

const CURSOR_MDC = `---
description: Recall and record shared team lessons with oncefix across Cursor, Claude Code, and Codex
alwaysApply: true
---

${AGENT_INSTRUCTIONS_SECTION("cursor")}`;

const CLAUDE_SETTINGS = `${JSON.stringify(
  {
    hooks: {
      UserPromptSubmit: [
        {
          hooks: [
            {
              type: "command",
              command: "oncefix recall --agent claude-code --hook",
              timeout: 20,
            },
          ],
        },
      ],
    },
  },
  null,
  2,
)}
`;

const CODEX_HOOKS = `${JSON.stringify(
  {
    hooks: {
      UserPromptSubmit: [
        {
          hooks: [
            {
              type: "command",
              command: "oncefix recall --agent codex --hook",
              timeout: 20,
            },
          ],
        },
      ],
    },
  },
  null,
  2,
)}
`;

const PRE_COMMIT_STEP =
  "Optional pre-commit review hook: add `git diff --cached | oncefix review --agent <name>` to .git/hooks/pre-commit (or copy examples/git/pre-commit from the oncefix repo) and make it executable.";

const PATH_STEP =
  "Ensure `oncefix` is on PATH in non-interactive shells (e.g. `npm link` or symlink dist/oncefix.mjs into /usr/local/bin) and set ONCEFIX_DATAPACK (plus ONCEFIX_MEKO_URL / ONCEFIX_MEKO_TOKEN for Meko Cloud).";

export function planInitFiles(agent: InitAgent): { files: InitFile[]; nextSteps: string[] } {
  if (agent === "cursor") {
    return {
      files: [{ relPath: ".cursor/rules/oncefix.mdc", content: CURSOR_MDC }],
      nextSteps: [PATH_STEP, PRE_COMMIT_STEP],
    };
  }
  if (agent === "claude-code") {
    return {
      files: [
        { relPath: ".claude/settings.json", content: CLAUDE_SETTINGS },
        { relPath: ".claude/oncefix.md", content: `# oncefix snippet for CLAUDE.md\n\n${AGENT_INSTRUCTIONS_SECTION("claude-code")}` },
      ],
      nextSteps: [
        "Reference or paste .claude/oncefix.md into CLAUDE.md so Claude Code captures corrections with oncefix learn.",
        PATH_STEP,
        PRE_COMMIT_STEP,
      ],
    };
  }
  return {
    files: [
      { relPath: ".codex/hooks.json", content: CODEX_HOOKS },
      { relPath: ".codex/oncefix.md", content: `# oncefix snippet for AGENTS.md\n\n${AGENT_INSTRUCTIONS_SECTION("codex")}` },
    ],
    nextSteps: [
      "Trust the new project hook once in Codex CLI with /hooks (for a user-wide allowlisted hook, see examples/codex/ in the oncefix repo).",
      "Reference or paste .codex/oncefix.md into AGENTS.md.",
      PATH_STEP,
      PRE_COMMIT_STEP,
    ],
  };
}

/** True for any existing filesystem entry, including dangling symlinks. */
function pathEntryExists(absPath: string): boolean {
  try {
    lstatSync(absPath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

function writeAtomically(absPath: string, content: string): void {
  const dir = dirname(absPath);
  const tmpPath = join(dir, `.oncefix-tmp-${process.pid}-${randomBytes(6).toString("hex")}`);
  try {
    writeFileSync(tmpPath, content, { encoding: "utf8", flag: "wx" });
    // renameSync replaces regular files and symlinks atomically without following a symlink target.
    renameSync(tmpPath, absPath);
  } catch (error) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Best-effort cleanup of temp file.
    }
    throw error;
  }
}

export function initAgentConfig(opts: { agent: InitAgent; dir: string; force: boolean }): InitOutcome {
  const root = resolve(opts.dir);
  try {
    if (!statSync(root).isDirectory()) {
      return { ok: false, reason: "invalid-dir", message: `--dir is not a directory: ${root}` };
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return {
      ok: false,
      reason: "invalid-dir",
      message: code === "ENOENT" ? `--dir does not exist: ${root}` : `cannot access --dir ${root}: ${(error as Error).message}`,
    };
  }

  const { files, nextSteps } = planInitFiles(opts.agent);
  const resolved = files.map((file) => ({ ...file, absPath: join(root, file.relPath) }));

  try {
    if (!opts.force) {
      const existing = resolved.filter((file) => pathEntryExists(file.absPath)).map((file) => file.relPath);
      if (existing.length) return { ok: false, reason: "conflict", existing };
    }

    const created: string[] = [];
    try {
      for (const file of resolved) {
        mkdirSync(dirname(file.absPath), { recursive: true });
        if (opts.force) {
          // Reject replacing a directory with a file cleanly rather than failing mid-loop.
          try {
            if (lstatSync(file.absPath).isDirectory()) {
              return { ok: false, reason: "fs-error", message: `cannot replace directory ${file.relPath}` };
            }
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          }
          writeAtomically(file.absPath, file.content);
        } else {
          writeFileSync(file.absPath, file.content, { encoding: "utf8", flag: "wx" });
          created.push(file.absPath);
        }
      }
    } catch (error) {
      // Roll back files created earlier in this non-force run so failures never leave partial output.
      for (const path of created) {
        try {
          unlinkSync(path);
        } catch {
          // Ignore rollback cleanup failure.
        }
      }
      if (!opts.force && (error as NodeJS.ErrnoException).code === "EEXIST") {
        const existing = resolved.filter((file) => pathEntryExists(file.absPath)).map((file) => file.relPath);
        return { ok: false, reason: "conflict", existing: existing.length ? existing : resolved.map((f) => f.relPath) };
      }
      throw error;
    }
  } catch (error) {
    return { ok: false, reason: "fs-error", message: (error as Error).message };
  }

  return {
    ok: true,
    agent: opts.agent,
    dir: root,
    written: resolved.map((file) => file.relPath),
    nextSteps,
  };
}
