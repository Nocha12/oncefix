import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli";
import { InMemoryStore } from "../src/in-memory-store";
import { hasCliFlag, needsStdin } from "../src/stdin";

const temps: string[] = [];
const makeTemp = (prefix: string) => {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
};

afterEach(() => {
  while (temps.length) {
    rmSync(temps.pop()!, { recursive: true, force: true });
  }
});

describe("oncefix init", () => {
  it("generates .cursor/rules/oncefix.mdc for cursor without requiring Meko env vars", async () => {
    const dir = makeTemp("oncefix-init-cursor-");

    const result = await runCli(["init", "--agent", "cursor", "--dir", dir], { stdin: "", env: {} });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain(".cursor/rules/oncefix.mdc");
    const mdc = readFileSync(join(dir, ".cursor/rules/oncefix.mdc"), "utf8");
    expect(mdc).toContain("alwaysApply: true");
    expect(mdc).toContain("oncefix recall --agent cursor");
    expect(mdc).toContain("oncefix learn --agent cursor --dry-run");
  });

  it("generates project-shared .claude/settings.json and snippet for claude-code", async () => {
    const dir = makeTemp("oncefix-init-claude-");

    const result = await runCli(["init", "--agent", "claude-code"], { stdin: "", env: {}, cwd: dir });

    expect(result.code).toBe(0);
    const settings = JSON.parse(readFileSync(join(dir, ".claude/settings.json"), "utf8"));
    expect(settings.hooks.UserPromptSubmit[0].hooks[0].command).toBe("oncefix recall --agent claude-code --hook");
    expect(readFileSync(join(dir, ".claude/oncefix.md"), "utf8")).toContain("CLAUDE.md");
  });

  it("generates valid hook JSON and snippet for codex", async () => {
    const dir = makeTemp("oncefix-init-codex-");

    const result = await runCli(["init", "--agent", "codex", "--dir", dir], { stdin: "", env: {} });

    expect(result.code).toBe(0);
    const hooks = JSON.parse(readFileSync(join(dir, ".codex/hooks.json"), "utf8"));
    expect(hooks.hooks.UserPromptSubmit[0].hooks[0].command).toBe("oncefix recall --agent codex --hook");
    expect(readFileSync(join(dir, ".codex/oncefix.md"), "utf8")).toContain("AGENTS.md");
    expect(result.stdout).toContain("/hooks");
  });

  it("refuses to overwrite existing files atomically (and lists all conflicts) unless --force is passed", async () => {
    const dir = makeTemp("oncefix-init-atomic-");
    mkdirSync(join(dir, ".claude"), { recursive: true });
    writeFileSync(join(dir, ".claude/settings.json"), '{"custom":true}\n');

    const conflict = await runCli(["init", "--agent", "claude-code", "--dir", dir], { stdin: "", env: {} });
    expect(conflict.code).toBe(1);
    expect(conflict.stderr).toContain(".claude/settings.json");
    expect(conflict.stderr).toContain("--force");
    expect(existsSync(join(dir, ".claude/oncefix.md"))).toBe(false);
    expect(readFileSync(join(dir, ".claude/settings.json"), "utf8")).toBe('{"custom":true}\n');

    writeFileSync(join(dir, ".claude/oncefix.md"), "custom\n");
    const bothConflict = await runCli(["init", "--agent", "claude-code", "--dir", dir], { stdin: "", env: {} });
    expect(bothConflict.code).toBe(1);
    expect(bothConflict.stderr).toContain(".claude/settings.json");
    expect(bothConflict.stderr).toContain(".claude/oncefix.md");

    const forced = await runCli(["init", "--agent", "claude-code", "--dir", dir, "--force"], { stdin: "", env: {} });
    expect(forced.code).toBe(0);
    expect(JSON.parse(readFileSync(join(dir, ".claude/settings.json"), "utf8")).hooks.UserPromptSubmit).toBeDefined();
  });

  it("detects dangling symlinks without --force and replaces symlinks atomically without writing through them on --force", async () => {
    const dir = makeTemp("oncefix-init-symlink-");
    const outside = makeTemp("oncefix-outside-");
    const danglingTarget = join(outside, "never-create.txt");
    const existingTarget = join(outside, "untouched.txt");
    writeFileSync(existingTarget, "ORIGINAL\n");

    mkdirSync(join(dir, ".cursor/rules"), { recursive: true });
    symlinkSync(danglingTarget, join(dir, ".cursor/rules/oncefix.mdc"));

    const refused = await runCli(["init", "--agent", "cursor", "--dir", dir], { stdin: "", env: {} });
    expect(refused.code).toBe(1);
    expect(refused.stderr).toContain(".cursor/rules/oncefix.mdc");
    expect(existsSync(danglingTarget)).toBe(false);

    // Replace symlink with live target, then run --force: target outside repo must remain untouched.
    rmSync(join(dir, ".cursor/rules/oncefix.mdc"));
    symlinkSync(existingTarget, join(dir, ".cursor/rules/oncefix.mdc"));
    const forced = await runCli(["init", "--agent", "cursor", "--dir", dir, "--force"], { stdin: "", env: {} });
    expect(forced.code).toBe(0);
    expect(lstatSync(join(dir, ".cursor/rules/oncefix.mdc")).isSymbolicLink()).toBe(false);
    expect(readFileSync(existingTarget, "utf8")).toBe("ORIGINAL\n");
  });

  it("rejects missing/empty --dir, unsupported agents, and cross-command flags (including --dry-run on init)", async () => {
    const store = new InMemoryStore();
    const dir = makeTemp("oncefix-init-guards-");

    const missingDir = await runCli(["init", "--agent", "cursor", "--dir", join(dir, "does-not-exist")], { stdin: "", env: {} });
    expect(missingDir.code).toBe(2);
    expect(missingDir.stderr).toContain("does not exist");

    const emptyDir = await runCli(["init", "--agent", "cursor", "--dir", "   "], { stdin: "", env: {} });
    expect(emptyDir.code).toBe(2);
    expect(emptyDir.stderr).toContain("--dir");

    const dryRunInit = await runCli(["init", "--agent", "cursor", "--dir", dir, "--dry-run"], { stdin: "", env: {} });
    expect(dryRunInit.code).toBe(2);
    expect(dryRunInit.stderr).toContain("--dry-run is for learn only");
    expect(existsSync(join(dir, ".cursor/rules/oncefix.mdc"))).toBe(false);

    const badAgent = await runCli(["init", "--agent", "vim", "--dir", dir], { stdin: "", env: {} });
    expect(badAgent.code).toBe(2);
    expect(badAgent.stderr).toContain("cursor, claude-code, codex");

    const badForce = await runCli(["recall", "--agent", "codex", "--task", "x", "--force"], { stdin: "", env: {}, store });
    expect(badForce.code).toBe(2);
    expect(badForce.stderr).toContain("init only");

    const badDir = await runCli(["recall", "--agent", "codex", "--task", "x", "--dir", dir], { stdin: "", env: {}, store });
    expect(badDir.code).toBe(2);
    expect(badDir.stderr).toContain("init only");

    const badTask = await runCli(["init", "--agent", "cursor", "--dir", dir, "--task", "x"], { stdin: "", env: {} });
    expect(badTask.code).toBe(2);
    expect(badTask.stderr).toContain("--task is for recall only");

    const badLimit = await runCli(["init", "--agent", "cursor", "--dir", dir, "--limit", "5"], { stdin: "", env: {} });
    expect(badLimit.code).toBe(2);
    expect(badLimit.stderr).toContain("--limit is for report only");
  });
});

describe("stdin allowlist (needsStdin / hasCliFlag)", () => {
  it("skips stdin on TTY, non-stdin commands, unknown commands, --help, and flag-driven recall/learn", () => {
    expect(needsStdin(["review", "--agent", "codex"], true)).toBe(false);
    expect(needsStdin(["review", "--agent", "codex"], false)).toBe(true);
    expect(needsStdin(["init", "--agent", "cursor"], false)).toBe(false);
    expect(needsStdin(["report", "--agent", "codex"], false)).toBe(false);
    expect(needsStdin(["gaps", "--agent", "codex"], false)).toBe(false);
    expect(needsStdin(["--help"], false)).toBe(false);
    expect(needsStdin([], false)).toBe(false);
    expect(needsStdin(["typo"], false)).toBe(false);
    expect(needsStdin(["recall", "--agent", "codex"], false)).toBe(true);
    expect(needsStdin(["recall", "--agent", "codex", "--task", "install"], false)).toBe(false);
    expect(needsStdin(["learn", "--agent", "cursor"], false)).toBe(true);
    expect(needsStdin(["learn", "--agent", "cursor", "--rule", "Use pnpm"], false)).toBe(false);
  });

  it("does not mistake a flag value or token after -- for a CLI flag", () => {
    expect(hasCliFlag(["recall", "--agent", "--task"], ["--task"])).toBe(false);
    expect(hasCliFlag(["recall", "--agent", "codex", "--", "--task"], ["--task"])).toBe(false);
    expect(hasCliFlag(["recall", "--agent", "codex", "--task=install"], ["--task"])).toBe(true);
  });
});
