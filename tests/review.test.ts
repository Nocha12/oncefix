import { describe, expect, it } from "vitest";
import { Ledger } from "../src/ledger";
import { InMemoryStore } from "../src/in-memory-store";
import { Reviewer } from "../src/review";

const DOCS_DIFF = `diff --git a/docs/setup.md b/docs/setup.md
--- a/docs/setup.md
+++ b/docs/setup.md
@@ -10,4 +10,5 @@ ## Install
 Clone the repository.
-Run yarn.
+Run the installer:
+    npm install
 Then start the server.
`;

const setup = async () => {
  const store = new InMemoryStore();
  const ledger = new Ledger(store);
  const pnpm = await ledger.learn(
    {
      rule: "Install packages with pnpm, never npm",
      why: "npm rewrote the lockfile and CI broke",
      scope: ["package.json", "docs/**/*.md"],
      forbid: ["\\bnpm install"],
    },
    { agent: "claude-code" },
  );
  return { store, ledger, pnpm, reviewer: new Reviewer(ledger, store) };
};

describe("review", () => {
  it("blocks another agent's change that repeats a mistake the team already corrected", async () => {
    const { reviewer, pnpm } = await setup();

    const review = await reviewer.review({ diff: DOCS_DIFF, agent: "codex" });

    expect(review.verdict).toBe("block");
    expect(review.findings).toEqual([
      {
        lessonId: pnpm.id,
        rule: "Install packages with pnpm, never npm",
        why: "npm rewrote the lockfile and CI broke",
        learnedFrom: "claude-code",
        path: "docs/setup.md",
        line: 12,
        text: "    npm install",
      },
    ]);
  });

  it("passes a change that only removes the forbidden text or leaves it untouched", async () => {
    const { reviewer } = await setup();
    const diff = `--- a/docs/setup.md
+++ b/docs/setup.md
@@ -1,3 +1,3 @@
 Older note: npm install used to work.
-npm install
+pnpm install
`;
    const review = await reviewer.review({ diff, agent: "codex" });

    expect(review.verdict).toBe("pass");
    expect(review.findings).toEqual([]);
  });

  it("ignores the forbidden text in files outside the lesson's scope", async () => {
    const { reviewer } = await setup();
    const diff = `--- a/src/cli.ts
+++ b/src/cli.ts
@@ -1,1 +1,2 @@
 const help = "usage";
+const hint = "run npm install first";
`;
    expect((await reviewer.review({ diff, agent: "codex" })).verdict).toBe("pass");
  });

  it("reports each file's own line numbers across several files and hunks", async () => {
    const { reviewer } = await setup();
    const diff = `--- a/docs/a.md
+++ b/docs/a.md
@@ -1,2 +1,2 @@
 one
+npm install a
@@ -40,2 +41,3 @@
 forty-one
 forty-two
+npm install b
--- /dev/null
+++ b/docs/new.md
@@ -0,0 +1,2 @@
+# New
+npm install c
`;
    const review = await reviewer.review({ diff, agent: "cursor" });

    expect(review.findings.map((finding) => `${finding.path}:${finding.line}`)).toEqual([
      "docs/a.md:2",
      "docs/a.md:43",
      "docs/new.md:2",
    ]);
  });

  it("matches a forbid pattern that is not a valid regular expression as plain text", async () => {
    const { reviewer, ledger } = await setup();
    await ledger.learn({ rule: "No console output in library code", scope: ["src/**"], forbid: ["console.log("] }, { agent: "cursor" });
    const diff = `--- a/src/lib.ts
+++ b/src/lib.ts
@@ -1,1 +1,2 @@
 export const a = 1;
+console.log(a);
`;
    expect((await reviewer.review({ diff, agent: "codex" })).findings.map((finding) => finding.rule)).toEqual([
      "No console output in library code",
    ]);
  });

  it("hands back lessons it cannot check automatically for the agent to confirm", async () => {
    const { reviewer, ledger } = await setup();
    const manual = await ledger.learn({ rule: "Explain the trade-off in the PR description" }, { agent: "cursor" });

    const review = await reviewer.review({ diff: DOCS_DIFF, agent: "codex" });

    expect(review.toConfirm).toEqual([{ lessonId: manual.id, rule: "Explain the trade-off in the PR description" }]);
  });

  it("leaves a trace that says which lessons were consulted and which one decided", async () => {
    const { reviewer, ledger, store, pnpm } = await setup();
    const utc = await ledger.learn({ rule: "Dates are stored in UTC", scope: ["src/**/*.ts"], forbid: ["toLocaleDateString"] }, { agent: "codex" });
    const manual = await ledger.learn({ rule: "Explain the trade-off in the PR description" }, { agent: "cursor" });

    const review = await reviewer.review({ diff: DOCS_DIFF, agent: "codex" });

    const [message, ...others] = store.messagesOf(review.conversationId);
    expect(others).toEqual([]);
    expect(message?.agentId).toBe("codex");
    expect(message?.input).toContain("docs/setup.md");
    expect(message?.output).toContain("block");
    expect(message?.reasoning).toContain(pnpm.id);
    expect(message?.reasoning).toContain(manual.id);
    expect(message?.reasoning).not.toContain(utc.id);
    expect(message?.reasoning).toContain("docs/setup.md:12");
    expect(message?.reasoning).toContain("claude-code");
  });

  it("reads a diff with Windows line endings, so an end-of-line pattern still matches", async () => {
    const store = new InMemoryStore();
    const ledger = new Ledger(store);
    await ledger.learn({ rule: "No trailing npm install", forbid: ["npm install$"] }, { agent: "claude-code" });
    const diff = "--- a/setup.sh\r\n+++ b/setup.sh\r\n@@ -1,1 +1,2 @@\r\n echo start\r\n+npm install\r\n";

    const review = await new Reviewer(ledger, store).review({ diff, agent: "codex" });

    expect(review.findings).toMatchObject([{ path: "setup.sh", line: 2, text: "npm install" }]);
  });
});
