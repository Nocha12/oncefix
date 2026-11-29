import { spawn } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPT = process.env.ONCEFIX_HOOK_SCRIPT ?? new URL("../examples/codex/oncefix-scoped-hook.sh", import.meta.url).pathname;

/** The hook installed in a scratch ~/.codex/hooks with its env file, an allowed project and a fake oncefix. */
function installed(fakeOncefix: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "oncefix-hook-test-")));
  const hooks = join(root, "codex-hooks");
  const project = join(root, "project");
  const elsewhere = join(root, "project-other");
  for (const dir of [hooks, join(project, "src"), elsewhere]) mkdirSync(dir, { recursive: true });
  copyFileSync(SCRIPT, join(hooks, "oncefix-scoped-hook.sh"));
  const bin = join(root, "oncefix.mjs");
  writeFileSync(bin, fakeOncefix);
  const env = join(hooks, "oncefix-scoped-hook.env");
  writeFileSync(env, `ONCEFIX_HOOK_DIRS=${project}/\r\nONCEFIX_BIN="${bin}"`);
  chmodSync(env, 0o600);
  return { script: join(hooks, "oncefix-scoped-hook.sh"), log: join(hooks, "oncefix-scoped-hook.log"), project, elsewhere, env };
}

/** Runs the hook as Codex would; `stdin: null` leaves stdin open, as a misbehaving agent might. */
function run(script: string, cwd: string, stdin: string | null) {
  return new Promise<{ code: number | null; stdout: string; ms: number }>((done) => {
    const started = Date.now();
    const env = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" };
    const child = spawn("/bin/sh", [script], { cwd, env, stdio: ["pipe", "pipe", "ignore"] });
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code, stdout, ms: Date.now() - started });
    });
    if (stdin !== null) child.stdin.end(stdin);
  });
}

const REPLY = JSON.stringify({ hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: "Team lessons" } });
const answers = (reply: string) => `process.stdin.resume(); process.stdin.on("end", () => { process.stdout.write(${JSON.stringify(reply)}); });`;

describe("the user-wide Codex hook", () => {
  it("leaves every other project alone at once, without waiting for stdin", async () => {
    const hook = installed(answers(REPLY));

    const result = await run(hook.script, hook.elsewhere, null);

    expect(result).toMatchObject({ code: 0, stdout: "" });
    expect(result.ms).toBeLessThan(2_000);
  });

  it("passes oncefix's reply to Codex in an allowed project and its subdirectories, and logs no prompt", async () => {
    const hook = installed(answers(REPLY));

    const result = await run(hook.script, join(hook.project, "src"), JSON.stringify({ prompt: "my private plan" }));

    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual(JSON.parse(REPLY));
    const log = readFileSync(hook.log, "utf8");
    expect(log).toContain("recall exit 0");
    expect(log).not.toContain("private plan");
  });

  it("drops anything oncefix prints that is not a hook reply", async () => {
    const hook = installed(answers("Warning: something went sideways"));

    const result = await run(hook.script, hook.project, JSON.stringify({ prompt: "x" }));

    expect(result).toMatchObject({ code: 0, stdout: "" });
  });

  it("ignores an env file that others could write, so no one else picks the program it runs", async () => {
    const hook = installed(answers(REPLY));
    chmodSync(hook.env, 0o666);

    const result = await run(hook.script, hook.project, JSON.stringify({ prompt: "x" }));

    expect(result).toMatchObject({ code: 0, stdout: "" });
  });

  it("ignores an env file that is a link, whose target others might write", async () => {
    const hook = installed(answers(REPLY));
    const target = `${hook.env}.target`;
    renameSync(hook.env, target);
    chmodSync(target, 0o666);
    symlinkSync(target, hook.env);

    const result = await run(hook.script, hook.project, JSON.stringify({ prompt: "x" }));

    expect(result).toMatchObject({ code: 0, stdout: "" });
  });
});
