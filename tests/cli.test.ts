import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "../src/cli";
import { InMemoryStore } from "../src/in-memory-store";
import { Ledger } from "../src/ledger";

const pnpm = {
  rule: "Install packages with pnpm, never npm",
  why: "npm rewrote the lockfile and CI broke",
  scope: ["docs/**/*.md"],
  forbid: ["\\bnpm install\\b"],
};

const withLesson = async () => {
  const store = new InMemoryStore();
  const { id } = await new Ledger(store).learn(pnpm, { agent: "claude-code" });
  return { store, id };
};

const diffAdding = (line: string) => `--- a/docs/setup.md
+++ b/docs/setup.md
@@ -1,2 +1,3 @@
 # Setup
+${line}
 Then start the server.
`;

const correction = {
  rule: "Install packages with pnpm, never npm",
  why: "npm rewrote the lockfile and CI broke",
  path: "docs/setup.md",
  scope: ["docs/**/*.md"],
  before: "Run npm install first.",
  after: "Run pnpm install first.",
};

describe("oncefix on a Meko datapack named in the environment", () => {
  const mcpReply = (payload: unknown) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: JSON.stringify(payload) }] } }));

  it("asks for a datapack when none is named", async () => {
    const result = await runCli(["recall", "--agent", "codex", "--task", "install"], { stdin: "", env: {} });

    expect(result).toMatchObject({ code: 2, stderr: expect.stringContaining("ONCEFIX_DATAPACK") });
  });

  it("sends the token from the token file to the Meko URL, for the named datapack", async () => {
    const dir = mkdtempSync(join(tmpdir(), "oncefix-cli-"));
    writeFileSync(join(dir, "token"), "secret-token\n");
    const calls: { url: string; auth: string; body: string }[] = [];
    const fetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, auth: new Headers(init.headers).get("authorization") ?? "", body: String(init.body) });
      return calls.length === 1 ? mcpReply({ id: "conv-session" }) : mcpReply({ results: { memory: [] } });
    }) as typeof globalThis.fetch;
    const env = { ONCEFIX_DATAPACK: "dp-1", ONCEFIX_MEKO_URL: "http://meko.test:7777", ONCEFIX_MEKO_TOKEN_FILE: join(dir, "token") };

    const result = await runCli(["recall", "--agent", "codex", "--task", "install"], { stdin: "", env, fetch });

    expect(result).toEqual({ code: 0, stdout: "", stderr: "" });
    expect(calls.map((c) => c.url)).toEqual(["http://meko.test:7777/mcp", "http://meko.test:7777/mcp"]);
    expect(calls.every((c) => c.auth === "Bearer secret-token")).toBe(true);
    expect(JSON.parse(calls[1]!.body).params.arguments).toMatchObject({ datapack_id: "dp-1", agent_id: "codex", query: "install" });
  });

  it("exits 3 with Meko's reason, and not the token, when Meko does not answer", async () => {
    const fetch = (async () => {
      throw new Error("connect ECONNREFUSED with Bearer secret-token");
    }) as typeof globalThis.fetch;
    const env = { ONCEFIX_DATAPACK: "dp-1", ONCEFIX_MEKO_TOKEN: "secret-token" };

    const result = await runCli(["review", "--agent", "codex"], { stdin: diffAdding("x"), env, fetch });

    expect(result.code).toBe(3);
    expect(result.stderr).toContain("is Meko running at http://127.0.0.1:7777");
    expect(result.stderr).not.toContain("secret-token");
  });

  it("leaves a password in the Meko URL out of its errors", async () => {
    const fetch = (async () => {
      throw new Error("down");
    }) as typeof globalThis.fetch;
    const env = { ONCEFIX_DATAPACK: "dp-1", ONCEFIX_MEKO_TOKEN: "t", ONCEFIX_MEKO_URL: "http://user:hunter2@meko.test:7777" };

    const result = await runCli(["recall", "--agent", "codex", "--task", "install"], { stdin: "", env, fetch });

    expect(result.code).toBe(3);
    expect(result.stderr).toContain("meko.test:7777");
    expect(result.stderr).not.toContain("hunter2");
  });
});

describe("oncefix learn", () => {
  it("saves the lesson a correction (JSON on stdin) teaches, and a later review by another agent blocks the repeat", async () => {
    const store = new InMemoryStore();

    const learned = await runCli(["learn", "--agent", "claude-code"], { stdin: JSON.stringify(correction), env: {}, store });
    const review = await runCli(["review", "--agent", "codex"], { stdin: diffAdding("Then npm install the rest."), env: {}, store });

    expect(learned.code).toBe(0);
    expect(learned.stdout).toContain("mem-1");
    expect(learned.stdout).toContain("forbid: \\bnpm\\b");
    expect(review.code).toBe(1);
    expect(review.stdout).toContain("learned from claude-code");
  });

  it("saves nothing and says why when the correction's pattern would also block the fix", async () => {
    const store = new InMemoryStore();
    const stdin = JSON.stringify({ ...correction, forbid: ["npm install"] });

    const result = await runCli(["learn", "--agent", "claude-code"], { stdin, env: {}, store });

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("matches-corrected-line");
    expect(result.stderr).toContain("Run pnpm install first.");
    expect((await store.memoryGetAll({ agentId: "x", page: 1, pageSize: 20 })).memories).toEqual([]);
  });

  it("shows the lesson without saving it on --dry-run", async () => {
    const store = new InMemoryStore();

    const result = await runCli(["learn", "--agent", "claude-code", "--dry-run"], { stdin: JSON.stringify(correction), env: {}, store });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("[lesson] Install packages with pnpm, never npm");
    expect((await store.memoryGetAll({ agentId: "x", page: 1, pageSize: 20 })).memories).toEqual([]);
  });

  it("refuses a correction with a key it does not know, rather than save a weaker lesson", async () => {
    const store = new InMemoryStore();
    const stdin = JSON.stringify({ ...correction, forbids: ["\\bnpm\\b"] });

    expect(await runCli(["learn", "--agent", "claude-code"], { stdin, env: {}, store })).toMatchObject({ code: 2, stderr: expect.stringContaining("forbids") });
  });

  it("refuses input that is not a correction", async () => {
    const store = new InMemoryStore();

    expect(await runCli(["learn", "--agent", "claude-code"], { stdin: "use pnpm", env: {}, store })).toMatchObject({ code: 2 });
    expect(await runCli(["learn", "--agent", "claude-code"], { stdin: JSON.stringify({ rule: "x", path: "a" }), env: {}, store })).toMatchObject({
      code: 2,
      stderr: expect.stringContaining("before"),
    });
  });
});

describe("oncefix review", () => {
  it("blocks a staged diff that repeats a lesson, naming the line, the lesson and where the trace is", async () => {
    const { store, id } = await withLesson();

    const result = await runCli(["review", "--agent", "cursor"], { stdin: diffAdding("Run npm install first."), env: {}, store });

    expect(result.code).toBe(1);
    expect(result.stdout).toContain("docs/setup.md:2");
    expect(result.stdout).toContain("Install packages with pnpm, never npm");
    expect(result.stdout).toContain(id);
    expect(result.stdout).toContain("learned from claude-code");
    expect(result.stdout).toContain("conv-1");
    expect(store.messagesOf("conv-1")).toHaveLength(1);
  });

  it("passes a diff that follows the lessons", async () => {
    const { store } = await withLesson();

    const result = await runCli(["review", "--agent", "cursor"], { stdin: diffAdding("Run pnpm install first."), env: {}, store });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("pass");
  });

  it("lists lessons it cannot check by itself, without blocking on them", async () => {
    const store = new InMemoryStore();
    const { id } = await new Ledger(store).learn({ rule: "Keep setup steps short", scope: ["docs/**"] }, { agent: "codex" });

    const result = await runCli(["review", "--agent", "cursor"], { stdin: diffAdding("Run pnpm install first."), env: {}, store });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`Keep setup steps short [${id}]`);
  });

  it("reads a file name git quoted because of non-ASCII characters", async () => {
    const { store, id } = await withLesson();
    const diff = `--- "a/docs/caf\\303\\251.md"\n+++ "b/docs/caf\\303\\251.md"\n@@ -1,1 +1,2 @@\n # Setup\n+Run npm install first.\n`;

    const result = await runCli(["review", "--agent", "cursor"], { stdin: diff, env: {}, store });

    expect(result.code).toBe(1);
    expect(result.stdout).toContain("docs/café.md:2");
    expect(result.stdout).toContain(id);
  });

  it("refuses --hook, so a hook flag can never turn a block into a pass", async () => {
    const { store } = await withLesson();

    const result = await runCli(["review", "--agent", "cursor", "--hook"], { stdin: diffAdding("Run npm install first."), env: {}, store });

    expect(result.code).toBe(2);
  });

  it("exits 4, not Meko's 3, on a fault of its own, so the commit hook does not take it for an outage", async () => {
    const store = new InMemoryStore();
    store.memoryGetAll = async () => {
      throw new TypeError("cannot read properties of undefined");
    };

    const result = await runCli(["review", "--agent", "cursor"], { stdin: diffAdding("x"), env: {}, store });

    expect(result.code).toBe(4);
    expect(result.stderr).toContain("TypeError");
  });

  it("passes an empty diff without asking the store for anything", async () => {
    const result = await runCli(["review", "--agent", "cursor"], { stdin: "", env: {}, store: new InMemoryStore() });

    expect(result).toMatchObject({ code: 0, stdout: expect.stringContaining("nothing staged") });
  });
});

describe("oncefix recall", () => {
  it("prints the lessons that match the task, for a hook to put in the agent's context", async () => {
    const { store, id } = await withLesson();

    const result = await runCli(["recall", "--agent", "codex", "--task", "install the packages with npm"], { stdin: "", env: {}, store });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("Install packages with pnpm, never npm");
    expect(result.stdout).toContain("npm rewrote the lockfile and CI broke");
    expect(result.stdout).toContain("learned from claude-code");
    expect(result.stdout).toContain(id);
  });

  it("prints nothing when no lesson matches, so the agent's context gets no noise", async () => {
    const { store } = await withLesson();

    const result = await runCli(["recall", "--agent", "codex", "--task", "rename a variable"], { stdin: "", env: {}, store });

    expect(result).toEqual({ code: 0, stdout: "", stderr: "" });
  });

  it("takes the task from the prompt in the JSON a Claude Code UserPromptSubmit hook sends", async () => {
    const { store } = await withLesson();
    const stdin = JSON.stringify({ session_id: "s1", hook_event_name: "UserPromptSubmit", prompt: "install the packages with npm" });

    const result = await runCli(["recall", "--agent", "claude-code"], { stdin, env: {}, store });

    expect(result.stdout).toContain("Install packages with pnpm, never npm");
  });

  it("answers a prompt hook with the lessons as additional context on --hook, and with nothing when none apply", async () => {
    const { store } = await withLesson();
    const hook = (prompt: string) => JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt });

    const found = await runCli(["recall", "--agent", "codex", "--hook"], { stdin: hook("install the packages with npm"), env: {}, store });
    const none = await runCli(["recall", "--agent", "codex", "--hook"], { stdin: hook("rename a variable"), env: {}, store });

    expect(found.code).toBe(0);
    expect(JSON.parse(found.stdout)).toEqual({
      hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: expect.stringContaining("Install packages with pnpm, never npm") },
    });
    expect(none).toEqual({ code: 0, stdout: "", stderr: "" });
  });

  it("does not search on a hook's input cut short, whose paths and ids are no task", async () => {
    const { store } = await withLesson();
    const cut = JSON.stringify({ hook_event_name: "UserPromptSubmit", cwd: "/work/shop", prompt: "install the packages with npm" }).slice(0, -2);

    const result = await runCli(["recall", "--agent", "codex", "--hook"], { stdin: cut, env: {}, store });

    expect(result).toEqual({ code: 0, stdout: "", stderr: "" });
  });

  it("does not stop the agent's prompt on --hook when Meko is down, and says so on stderr", async () => {
    const fetch = (async () => {
      throw new Error("down");
    }) as typeof globalThis.fetch;
    const env = { ONCEFIX_DATAPACK: "dp-1", ONCEFIX_MEKO_TOKEN: "t" };

    const result = await runCli(["recall", "--agent", "codex", "--hook"], { stdin: JSON.stringify({ prompt: "install" }), env, fetch });

    expect(result.code).toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("lessons not recalled");
  });

  it("sends REST calls to ONCEFIX_MEKO_REST_URL when the REST API lives on another host", async () => {
    const urls: string[] = [];
    const fetch = (async (input: string | URL | Request) => {
      urls.push(String(input));
      throw new Error("stop here");
    }) as typeof globalThis.fetch;
    const env = { ONCEFIX_DATAPACK: "dp-1", ONCEFIX_MEKO_TOKEN: "t", ONCEFIX_MEKO_URL: "https://mcp.example.test", ONCEFIX_MEKO_REST_URL: "https://api.example.test" };

    await runCli(["review", "--agent", "cursor"], { stdin: diffAdding("Run npm install first."), env, fetch });

    expect(urls.some((url) => url.startsWith("https://api.example.test/api/v1/memories?"))).toBe(true);
  });

  it("gives up on --hook within one deadline, before the agent's hook timeout kills it", async () => {
    const fetch = (() => new Promise<Response>(() => {})) as typeof globalThis.fetch;
    const env = { ONCEFIX_DATAPACK: "dp-1", ONCEFIX_MEKO_TOKEN: "t" };

    const started = Date.now();
    const result = await runCli(["recall", "--agent", "codex", "--hook"], { stdin: JSON.stringify({ prompt: "install" }), env, fetch, hookDeadlineMs: 50 });

    expect(Date.now() - started).toBeLessThan(1_000);
    expect(result).toMatchObject({ code: 0, stdout: "", stderr: expect.stringContaining("no answer within") });
  });

  it("keeps Meko's reply, which can quote the prompt, out of what --hook writes to stderr", async () => {
    const fetch = (async () =>
      Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "Error: could not parse my secret project plan" }] } })) as typeof globalThis.fetch;
    const env = { ONCEFIX_DATAPACK: "dp-1", ONCEFIX_MEKO_TOKEN: "t" };

    const result = await runCli(["recall", "--agent", "codex", "--hook"], { stdin: JSON.stringify({ prompt: "my secret project plan" }), env, fetch });

    expect(result).toMatchObject({ code: 0, stdout: "", stderr: expect.stringContaining("unexpected_reply") });
    expect(result.stderr).not.toContain("secret project plan");
  });

  it("never exits 2 on --hook, because a prompt hook that exits 2 blocks the person's prompt", async () => {
    const store = new InMemoryStore();

    const unknownOption = await runCli(["recall", "--agent", "codex", "--hook", "--colour"], { stdin: "{}", env: {}, store });
    const noDatapack = await runCli(["recall", "--agent", "codex", "--hook"], { stdin: JSON.stringify({ prompt: "install" }), env: {} });

    expect(unknownOption).toMatchObject({ code: 0, stdout: "", stderr: expect.stringContaining("lessons not recalled") });
    expect(noDatapack).toMatchObject({ code: 0, stdout: "", stderr: expect.stringContaining("ONCEFIX_DATAPACK") });
  });

  it("does not search on a hook's JSON that carries no prompt", async () => {
    const { store } = await withLesson();
    const stdin = JSON.stringify({ hook_event_name: "SessionStart", transcript_path: "/tmp/npm-install.jsonl" });

    expect(await runCli(["recall", "--agent", "codex"], { stdin, env: {}, store })).toMatchObject({ code: 2, stdout: "" });
    expect(await runCli(["recall", "--agent", "codex", "--hook"], { stdin, env: {}, store })).toMatchObject({ code: 0, stdout: "" });
  });

  it("takes the task from plain text on stdin", async () => {
    const { store } = await withLesson();

    const result = await runCli(["recall", "--agent", "codex"], { stdin: "install the packages with npm\n", env: {}, store });

    expect(result.stdout).toContain("Install packages with pnpm, never npm");
  });

  it("refuses to run without an agent name or a task", async () => {
    const { store } = await withLesson();

    expect(await runCli(["recall", "--task", "install"], { stdin: "", env: {}, store })).toMatchObject({ code: 2, stderr: expect.stringContaining("--agent") });
    expect(await runCli(["recall", "--agent", "codex"], { stdin: "  ", env: {}, store })).toMatchObject({ code: 2, stderr: expect.stringContaining("task") });
  });

  it("takes the agent name from ONCEFIX_AGENT", async () => {
    const { store } = await withLesson();

    const result = await runCli(["recall", "--task", "install the packages with npm"], { stdin: "", env: { ONCEFIX_AGENT: "codex" }, store });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("pnpm");
  });
});

describe("oncefix learn via CLI flags", () => {
  it("saves a lesson from --rule/--why/--path/--before/--after/--scope/--forbid flags and blocks another agent's repeat", async () => {
    const store = new InMemoryStore();

    const learned = await runCli(
      [
        "learn",
        "--agent",
        "cursor",
        "--rule",
        "Install packages with pnpm, never npm",
        "--why",
        "npm rewrote the lockfile and CI broke",
        "--path",
        "docs/setup.md",
        "--before",
        "Run npm install first.",
        "--after",
        "Run pnpm install first.",
        "--scope",
        "docs/**/*.md",
        "--scope",
        "README.md",
        "--forbid",
        "\\bnpm install\\b",
      ],
      { stdin: "", env: {}, store },
    );
    const review = await runCli(["review", "--agent", "codex"], { stdin: diffAdding("Run npm install now."), env: {}, store });

    expect(learned.code).toBe(0);
    expect(learned.stdout).toContain("oncefix learn: saved mem-1");
    expect(learned.stdout).toContain("scope: docs/**/*.md, README.md");
    expect(learned.stdout).toContain("forbid: \\bnpm install\\b");
    expect(review.code).toBe(1);
    expect(review.stdout).toContain("learned from cursor");
  });

  it("supports --dry-run with CLI flags without writing to the store", async () => {
    const store = new InMemoryStore();

    const result = await runCli(
      [
        "learn",
        "--agent",
        "claude-code",
        "--dry-run",
        "--rule",
        "Install packages with pnpm, never npm",
        "--path",
        "docs/setup.md",
        "--before",
        "Run npm install first.",
        "--after",
        "Run pnpm install first.",
      ],
      { stdin: "", env: {}, store },
    );

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("would save (dry run)");
    expect((await store.memoryGetAll({ agentId: "x", page: 1, pageSize: 20 })).memories).toEqual([]);
  });

  it("rejects missing required flags, mixed flags+stdin, and learn flags on other commands", async () => {
    const store = new InMemoryStore();

    const missing = await runCli(["learn", "--agent", "cursor", "--rule", "Use pnpm"], { stdin: "", env: {}, store });
    expect(missing.code).toBe(2);
    expect(missing.stderr).toContain("--path");
    expect(missing.stderr).toContain("--before");
    expect(missing.stderr).toContain("--after");

    const mixed = await runCli(
      ["learn", "--agent", "cursor", "--rule", "Use pnpm", "--path", "a.md", "--before", "npm", "--after", "pnpm"],
      { stdin: JSON.stringify(correction), env: {}, store },
    );
    expect(mixed.code).toBe(2);
    expect(mixed.stderr).toContain("not both");

    const wrongCmd = await runCli(["recall", "--agent", "cursor", "--task", "x", "--rule", "y"], { stdin: "", env: {}, store });
    expect(wrongCmd.code).toBe(2);
    expect(wrongCmd.stderr).toContain("learn only");

    const blankWhy = await runCli(
      ["learn", "--agent", "cursor", "--rule", "Use pnpm", "--why", "   ", "--path", "a.md", "--before", "npm", "--after", "pnpm"],
      { stdin: "", env: {}, store },
    );
    expect(blankWhy.code).toBe(2);
    expect(blankWhy.stderr).toContain("--why");

    const blankScope = await runCli(
      ["learn", "--agent", "cursor", "--rule", "Use pnpm", "--path", "a.md", "--before", "npm", "--after", "pnpm", "--scope", "  "],
      { stdin: "", env: {}, store },
    );
    expect(blankScope.code).toBe(2);
    expect(blankScope.stderr).toContain("--scope");

    const blankForbid = await runCli(
      ["learn", "--agent", "cursor", "--rule", "Use pnpm", "--path", "a.md", "--before", "npm", "--after", "pnpm", "--forbid", ""],
      { stdin: "", env: {}, store },
    );
    expect(blankForbid.code).toBe(2);
    expect(blankForbid.stderr).toContain("--forbid");
  });
});
