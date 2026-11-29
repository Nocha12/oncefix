import { spawnSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The hook in examples/git/pre-commit, run by real git, with a fake `oncefix` that exits as told and keeps the diff it was given.
const commitWith = (fakeExit: number, options: { gitConfig?: string[]; path?: string; noOncefix?: boolean } = {}) => {
  const dir = mkdtempSync(join(tmpdir(), "oncefix-hook-"));
  const bin = join(dir, "bin");
  const repo = join(dir, "repo");
  const git = (...args: string[]) => spawnSync("git", args, { cwd: repo, encoding: "utf8", env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` } });
  spawnSync("mkdir", ["-p", bin, repo]);
  if (!options.noOncefix) {
    writeFileSync(join(bin, "oncefix"), `#!/bin/sh\ncat > "${join(dir, "seen.diff")}"\nexit ${fakeExit}\n`);
    chmodSync(join(bin, "oncefix"), 0o755);
  }
  git("init", "-q");
  for (const setting of ["user.email=t@example.invalid", "user.name=t", ...(options.gitConfig ?? [])]) git("config", ...setting.split("="));
  copyFileSync(resolve("examples/git/pre-commit"), join(repo, ".git/hooks/pre-commit"));
  chmodSync(join(repo, ".git/hooks/pre-commit"), 0o755);
  const path = options.path ?? "setup.md";
  writeFileSync(join(repo, path), "Run pnpm install first.\n");
  git("add", ".");
  const commit = git("commit", "-qm", "change");
  const seen = (() => {
    try {
      return readFileSync(join(dir, "seen.diff"), "utf8");
    } catch {
      return "";
    }
  })();
  return { committed: commit.status === 0, stderr: commit.stderr, seen };
};

describe("the git pre-commit hook", () => {
  it("commits on a pass and refuses on a block", () => {
    expect(commitWith(0).committed).toBe(true);
    expect(commitWith(1)).toMatchObject({ committed: false, stderr: expect.stringContaining("commit refused") });
  });

  it("lets a commit through with a warning only when Meko cannot be reached", () => {
    expect(commitWith(3)).toMatchObject({ committed: true, stderr: expect.stringContaining("not reviewed") });
    expect(commitWith(2)).toMatchObject({ committed: false, stderr: expect.stringContaining("not set up") });
    expect(commitWith(4)).toMatchObject({ committed: false, stderr: expect.stringContaining("exit 4") });
    expect(commitWith(0, { noOncefix: true })).toMatchObject({ committed: false, stderr: expect.stringContaining("not on PATH") });
  });

  it("hands oncefix b/ paths, unquoted, whatever the person's git config says", () => {
    const { seen } = commitWith(0, { gitConfig: ["diff.mnemonicPrefix=true", "core.quotePath=true"], path: "café.md" });

    expect(seen).toContain("+++ b/café.md");
  });
});
