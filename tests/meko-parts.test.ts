import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { runCli } from "../src/cli";
import { InMemoryStore } from "../src/in-memory-store";
import { Ledger } from "../src/ledger";
import { MekoStore } from "../src/meko-store";
import { teamReport } from "../src/report";
import { Reviewer } from "../src/review";

// Replies recorded from Meko Cloud on 2026-11-28 by scripts/record-meko-cloud-parts.mjs.
const recorded = (name: string): { status: number; contentType: string; raw: string } =>
  JSON.parse(readFileSync(new URL(`./fixtures/meko-cloud/${name}.json`, import.meta.url), "utf8"));

const fakeCloud = (replies: Record<string, string>) => {
  const calls: { tool: string; args: Record<string, unknown> }[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const { params } = JSON.parse(String(init?.body));
    calls.push({ tool: params.name, args: params.arguments });
    const name = replies[params.name];
    if (!name) throw new Error(`fakeCloud has no reply for ${params.name}`);
    const { status, contentType, raw } = recorded(name);
    return new Response(raw, { status, headers: { "content-type": contentType } });
  };
  return { calls, fetch: fetch as typeof globalThis.fetch };
};
const DATAPACK = "11111111-1111-1111-1111-111111111111";
const cloudStore = (replies: Record<string, string>) => {
  const cloud = fakeCloud(replies);
  return { store: new MekoStore({ baseUrl: "https://mcp.mekodata.ai", token: "cloud-key", datapackId: DATAPACK, fetch: cloud.fetch }), calls: cloud.calls };
};

const DOCS_DIFF = `--- a/docs/setup.md
+++ b/docs/setup.md
@@ -10,2 +10,3 @@
 Clone the repository.
+    npm install
 Then start the server.
`;
const pnpm = { rule: "Install packages with pnpm, never npm", why: "npm rewrote the lockfile and CI broke", scope: ["docs/**/*.md"], forbid: ["\\bnpm install"] };

describe("a review keeps every part of its decision in the context", () => {
  it("stores an audit report as an artifact in the review's conversation", async () => {
    const store = new InMemoryStore();
    const ledger = new Ledger(store);
    const lesson = await ledger.learn(pnpm, { agent: "claude-code" });

    const review = await new Reviewer(ledger, store).review({ diff: DOCS_DIFF, agent: "codex" });

    const [report, ...others] = store.artifactsOf(review.conversationId);
    expect(others).toEqual([]);
    expect(report?.filename).toMatch(/^oncefix-review-.*\.md$/);
    expect(report?.contentType).toBe("text/markdown");
    expect(report?.content).toContain("block");
    expect(report?.content).toContain("docs/setup.md:11");
    expect(report?.content).toContain(pnpm.rule);
    expect(report?.content).toContain(lesson.id);
    expect(report?.content).toContain("claude-code");
    expect(review.artifact).toBe(report?.hash);
  });

  it("tags the review turn with machine-readable metadata and the steps it took", async () => {
    const store = new InMemoryStore();
    const ledger = new Ledger(store);
    const lesson = await ledger.learn(pnpm, { agent: "claude-code" });
    const other = await ledger.learn({ rule: "Dates are stored in UTC" }, { agent: "cursor" });

    const review = await new Reviewer(ledger, store).review({ diff: DOCS_DIFF, agent: "codex" });

    const [message] = store.messagesOf(review.conversationId);
    expect(message?.metadata).toEqual({
      oncefix: "review",
      verdict: "block",
      agent: "codex",
      consulted: [other.id, lesson.id],
      blocked: [{ lesson: lesson.id, rule: pnpm.rule, learned_from: "claude-code", lines: 1 }],
    });
    expect(message?.plan?.length).toBeGreaterThanOrEqual(2);
  });
});

describe("teamReport: which lessons saved which agents", () => {
  const blockAs = async (reviewer: Reviewer, agent: string) => reviewer.review({ diff: DOCS_DIFF, agent });

  it("counts blocks per lesson and the agents a lesson saved that did not teach it", async () => {
    const store = new InMemoryStore();
    const ledger = new Ledger(store);
    const lesson = await ledger.learn(pnpm, { agent: "claude-code" });
    const reviewer = new Reviewer(ledger, store);
    await blockAs(reviewer, "codex");
    await blockAs(reviewer, "codex");
    await blockAs(reviewer, "cursor");
    await blockAs(reviewer, "claude-code");
    await reviewer.review({ diff: DOCS_DIFF.replace("npm install", "pnpm install"), agent: "cursor" });
    await store.conversationCreate({ agentId: "codex", title: "Something else" });

    const report = await teamReport(store, { agent: "oncefix", limit: 50 });

    expect(report.reviews).toBe(5);
    expect(report.blocked).toBe(4);
    expect(report.lessons).toEqual([
      { lesson: lesson.id, rule: pnpm.rule, learnedFrom: "claude-code", blocks: 4, agents: ["claude-code", "codex", "cursor"], savedOthers: 3 },
    ]);
  });

  it("puts the lessons that saved other agents most first", async () => {
    const store = new InMemoryStore();
    const ledger = new Ledger(store);
    const a = await ledger.learn(pnpm, { agent: "claude-code" });
    const b = await ledger.learn({ rule: "No console output", scope: ["docs/**/*.md"], forbid: ["console\\.log"] }, { agent: "codex" });
    const reviewer = new Reviewer(ledger, store);
    await reviewer.review({ diff: DOCS_DIFF, agent: "claude-code" });
    await reviewer.review({ diff: DOCS_DIFF.replace("npm install", "console.log(1)"), agent: "cursor" });
    await reviewer.review({ diff: DOCS_DIFF.replace("npm install", "console.log(2)"), agent: "claude-code" });

    const report = await teamReport(store, { agent: "oncefix", limit: 50 });

    expect(report.lessons.map((row) => [row.lesson, row.savedOthers])).toEqual([
      [b.id, 2],
      [a.id, 0],
    ]);
  });
});

describe("MekoStore: the other parts of the context", () => {
  it("sends the review's metadata as a JSON string and its plan as a list", async () => {
    const { store, calls } = cloudStore({ conversation_add_message: "conversation_add_message.metadata" });

    await store.conversationAddMessage({ conversationId: "c1", agentId: "codex", input: "i", output: "o", reasoning: "r", metadata: { verdict: "block" }, plan: ["a", "b"] });

    expect(calls[0]!.args).toMatchObject({ conversation_id: "c1", metadata: JSON.stringify({ verdict: "block" }), plan: ["a", "b"] });
  });

  it("stores an artifact base64-encoded and returns Meko's content hash", async () => {
    const { store, calls } = cloudStore({ artifact_put: "artifact_put" });

    const saved = await store.artifactPut({ agentId: "codex", conversationId: "c1", filename: "r.md", contentType: "text/markdown", content: "# oncefix review: block\n" });

    expect(saved).toEqual({ hash: "41dcc6c9ba45269f72cbb4b30af5a5bd4bbf04803bae96ad298eec8443b41323" });
    expect(Buffer.from(String(calls[0]!.args.content_base64), "base64").toString()).toBe("# oncefix review: block\n");
  });

  it("lists recent conversations with their agents and reads a conversation's turns with metadata", async () => {
    const { store, calls } = cloudStore({ conversation_list: "conversation_list", conversation_get: "conversation_get.messages" });

    const { conversations: listed, hasMore } = await store.conversationList({ agentId: "oncefix", limit: 2, offset: 0 });
    expect(hasMore).toBe(true);
    const turns = await store.conversationMessages({ conversationId: listed[0]!.id, agentId: listed[0]!.agentId });

    expect(listed[0]).toEqual({ id: "46a757f153924f539edeba1efc1ec53d", agentId: "codex", title: "Review of docs/setup.md" });
    expect(calls[1]!.args).toMatchObject({ agent_id: "codex", include_messages: true });
    expect(turns[0]?.metadata).toMatchObject({ oncefix: "review", verdict: "block", blocked: [{ learned_from: "claude-code" }] });
  });

  it("turns Self-learning's open to-dos into the searches that found nothing", async () => {
    const { store, calls } = cloudStore({ conversation_create: "conversation_create.session", selflearning_status: "selflearning_status" });

    const gaps = await store.weakSearches({ agentId: "oncefix" });

    // Cloud refuses selflearning_status with an agent_id ("Unexpected keyword argument").
    const call = calls.find((c) => c.tool === "selflearning_status");
    expect(call?.args).not.toHaveProperty("agent_id");

    expect(gaps).toContainEqual({ todo: "add_context", search: "add a dependency to the project", count: 1, detail: "weak match" });
  });
});

describe("oncefix report and gaps", () => {
  it("prints the lessons that saved other agents", async () => {
    const store = new InMemoryStore();
    const ledger = new Ledger(store);
    await ledger.learn(pnpm, { agent: "claude-code" });
    await new Reviewer(ledger, store).review({ diff: DOCS_DIFF, agent: "codex" });

    const result = await runCli(["report", "--agent", "oncefix"], { stdin: "", env: {}, store });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain("1 review(s), 1 blocked");
    expect(result.stdout).toContain(pnpm.rule);
    expect(result.stdout).toMatch(/learned from claude-code.*saved codex/);
  });

  it("prints searches that found little as lessons to write", async () => {
    const store = new InMemoryStore();
    store.weak = [{ todo: "add_context", search: "add a dependency to the project", count: 3, detail: "weak match" }];

    const result = await runCli(["gaps", "--agent", "oncefix"], { stdin: "", env: {}, store });

    expect(result.code).toBe(0);
    expect(result.stdout).toContain('"add a dependency to the project" (asked 3 times, weak match)');
  });

  it("says so when Self-learning has nothing open", async () => {
    const result = await runCli(["gaps", "--agent", "oncefix"], { stdin: "", env: {}, store: new InMemoryStore() });

    expect(result).toEqual({ code: 0, stdout: "oncefix gaps: no weak searches to cover\n", stderr: "" });
  });
});

describe("review fixes after the independent review", () => {
  const failing = (store: InMemoryStore, method: "artifactPut" | "conversationAddMessage") => {
    (store as unknown as Record<string, unknown>)[method] = async () => {
      throw new Error("quota");
    };
    return store;
  };

  it("keeps a block a block when the audit report cannot be stored", async () => {
    const store = new InMemoryStore();
    await new Ledger(store).learn(pnpm, { agent: "claude-code" });
    failing(store, "artifactPut");

    const result = await runCli(["review", "--agent", "codex"], { stdin: DOCS_DIFF, env: {}, store });

    expect(result.code).toBe(1);
    expect(result.stdout).toContain("block");
    expect(result.stderr).toContain("audit report not stored");
  });

  it("keeps a block a block when the trace turn cannot be written", async () => {
    const store = new InMemoryStore();
    await new Ledger(store).learn(pnpm, { agent: "claude-code" });
    failing(store, "conversationAddMessage");

    const result = await runCli(["review", "--agent", "codex"], { stdin: DOCS_DIFF, env: {}, store });

    expect(result.code).toBe(1);
    expect(result.stderr).toContain("trace not stored");
  });

  it("does not count blocks of a lesson with no known origin as saving another agent", async () => {
    const store = new InMemoryStore();
    const ledger = new Ledger(store);
    await store.memoryAdd({ text: "[lesson] Install packages with pnpm, never npm\nscope: docs/**/*.md\nforbid: \\bnpm install", agentId: "x" });
    await new Reviewer(ledger, store).review({ diff: DOCS_DIFF, agent: "codex" });

    const report = await teamReport(store, { agent: "oncefix", limit: 50 });

    expect(report.lessons[0]).toMatchObject({ blocks: 1, savedOthers: 0 });
  });

  it("pages past other conversations until it has the reviews asked for, and says when it stopped early", async () => {
    const store = new InMemoryStore();
    const ledger = new Ledger(store);
    await ledger.learn(pnpm, { agent: "claude-code" });
    const reviewer = new Reviewer(ledger, store);
    for (let i = 0; i < 3; i++) await reviewer.review({ diff: DOCS_DIFF, agent: "codex" });
    for (let i = 0; i < 120; i++) await store.conversationCreate({ agentId: "codex", title: "oncefix session" });

    const all = await teamReport(store, { agent: "oncefix", limit: 50 });
    const two = await teamReport(store, { agent: "oncefix", limit: 2 });

    expect(all).toMatchObject({ reviews: 3, truncated: false });
    expect(two).toMatchObject({ reviews: 2, truncated: true });
  });

  it("counts a conversation it cannot read and a review still being written instead of failing or hiding them", async () => {
    const store = new InMemoryStore();
    const ledger = new Ledger(store);
    await ledger.learn(pnpm, { agent: "claude-code" });
    const reviewer = new Reviewer(ledger, store);
    await reviewer.review({ diff: DOCS_DIFF, agent: "codex" });
    await store.conversationCreate({ agentId: "cursor", title: "Review of docs/setup.md" });
    const { id: broken } = await store.conversationCreate({ agentId: "codex", title: "Review of docs/other.md" });
    const read = store.conversationMessages.bind(store);
    store.conversationMessages = async (input) => {
      if (input.conversationId === broken) throw new Error("gone");
      return read(input);
    };

    const report = await teamReport(store, { agent: "oncefix", limit: 50 });
    const printed = await runCli(["report", "--agent", "oncefix"], { stdin: "", env: {}, store });

    expect(report).toMatchObject({ reviews: 1, pending: 1, unreadable: 1 });
    expect(printed.code).toBe(0);
    expect(printed.stdout).toContain("1 still being written");
    expect(printed.stdout).toContain("1 could not be read");
  });

  it("refuses a --limit that is not a whole number from 1 to 500", async () => {
    for (const limit of ["0", "501", "abc"]) {
      const result = await runCli(["report", "--agent", "oncefix", "--limit", limit], { stdin: "", env: {}, store: new InMemoryStore() });
      expect(result.code).toBe(2);
    }
  });

  it("asks Self-learning inside the agent's reused session conversation (Cloud refuses it without one)", async () => {
    const { store, calls } = cloudStore({ conversation_create: "conversation_create.session", selflearning_status: "selflearning_status" });

    await store.weakSearches({ agentId: "oncefix" });

    expect(calls.map((c) => c.tool)).toEqual(["conversation_create", "selflearning_status"]);
    expect(calls[0]!.args).toMatchObject({ session_id: "oncefix:oncefix" });
    expect(calls[1]!.args).toHaveProperty("conversation_id");
  });
});
