import { describe, expect, it } from "vitest";
import { Ledger } from "../src/ledger";
import { InMemoryStore } from "../src/in-memory-store";

const pnpm = {
  rule: "Install packages with pnpm, never npm",
  why: "npm rewrote the lockfile and CI broke",
  scope: ["package.json", "docs/**/*.md"],
  forbid: ["npm install"],
};
const utc = {
  rule: "Dates are stored in UTC",
  why: "A report showed yesterday's orders as today's",
  scope: ["src/**/*.ts"],
  forbid: ["toLocaleDateString"],
};

describe("ledger", () => {
  it("lets a different agent recall a lesson learned in another agent's session", async () => {
    const ledger = new Ledger(new InMemoryStore());
    await ledger.learn(pnpm, { agent: "claude-code" });

    const recalled = await ledger.recall({ task: "install a date library with pnpm or npm", agent: "codex" });

    expect(recalled.map((hit) => hit.lesson.rule)).toEqual(["Install packages with pnpm, never npm"]);
    expect(recalled[0]?.lesson.learnedFrom).toBe("claude-code");
  });

  it("recalls nothing for an unrelated task", async () => {
    const ledger = new Ledger(new InMemoryStore());
    await ledger.learn(pnpm, { agent: "claude-code" });

    expect(await ledger.recall({ task: "rename the login button", agent: "codex" })).toEqual([]);
  });

  it("lists the lessons that apply to the files being changed, whatever the task says", async () => {
    const ledger = new Ledger(new InMemoryStore());
    await ledger.learn(pnpm, { agent: "claude-code" });
    await ledger.learn(utc, { agent: "codex" });
    await ledger.learn({ rule: "Explain the trade-off in the PR description" }, { agent: "cursor" });

    const applicable = await ledger.applicableTo(["src/orders/report.ts"], { agent: "cursor" });

    expect(applicable.map((hit) => hit.lesson.rule).sort()).toEqual([
      "Dates are stored in UTC",
      "Explain the trade-off in the PR description",
    ]);
  });

  it("finds applicable lessons beyond the first page of memories", async () => {
    const store = new InMemoryStore();
    const ledger = new Ledger(store);
    await ledger.learn(utc, { agent: "codex" });
    for (let i = 0; i < 45; i++) await store.memoryAdd({ text: `note ${i}`, agentId: "codex" });

    const applicable = await ledger.applicableTo(["src/a.ts"], { agent: "cursor" });

    expect(applicable.map((hit) => hit.lesson.rule)).toEqual(["Dates are stored in UTC"]);
  });

  it("matches docs/**/*.md against nested and direct files but not other folders", async () => {
    const ledger = new Ledger(new InMemoryStore());
    await ledger.learn(pnpm, { agent: "claude-code" });
    const rulesFor = async (path: string) =>
      (await ledger.applicableTo([path], { agent: "codex" })).map((hit) => hit.lesson.rule);

    expect(await rulesFor("docs/setup.md")).toHaveLength(1);
    expect(await rulesFor("docs/guides/deploy/first.md")).toHaveLength(1);
    expect(await rulesFor("package.json")).toHaveLength(1);
    expect(await rulesFor("web/package.json")).toHaveLength(0);
    expect(await rulesFor("src/docs/setup.md")).toHaveLength(0);
  });

  it("saves the lesson a correction teaches, and a later change by another agent that repeats it finds that lesson", async () => {
    const ledger = new Ledger(new InMemoryStore());

    const learned = await ledger.learnFrom(
      { rule: "Install packages with pnpm, never npm", path: "docs/setup.md", before: "Run npm install first.", after: "Run pnpm install first." },
      { agent: "claude-code" },
    );

    expect(learned).toMatchObject({ ok: true, notes: ["proposed-pattern"] });
    const applicable = await ledger.applicableTo(["docs/setup.md"], { agent: "codex" });
    expect(applicable.map((hit) => hit.lesson)).toEqual([
      { rule: "Install packages with pnpm, never npm", why: "", scope: ["docs/setup.md"], forbid: ["\\bnpm\\b"], learnedFrom: "claude-code" },
    ]);
  });

  it("saves nothing when a correction's pattern would also block the corrected line", async () => {
    const ledger = new Ledger(new InMemoryStore());

    const learned = await ledger.learnFrom(
      { rule: "Install packages with pnpm, never npm", path: "docs/setup.md", before: "Run npm install first.", after: "Run pnpm install first.", forbid: ["npm install"] },
      { agent: "claude-code" },
    );

    expect(learned).toMatchObject({ ok: false, problems: [{ problem: "matches-corrected-line" }] });
    expect(await ledger.applicableTo(["docs/setup.md"], { agent: "codex" })).toEqual([]);
  });

  it("refuses to save a lesson that would read back differently from how it was written", async () => {
    const ledger = new Ledger(new InMemoryStore());

    await expect(ledger.learn({ rule: "Use pnpm\nforbid: .*" }, { agent: "claude-code" })).rejects.toThrow(/read back/);
    await expect(ledger.learn({ rule: "No var", forbid: ["var "] }, { agent: "claude-code" })).rejects.toThrow(/read back/);
    expect(await ledger.applicableTo(["a.ts"], { agent: "codex" })).toEqual([]);
  });

  it("lists a lesson once even when a lesson saved mid-listing shifts the pages", async () => {
    const store = new InMemoryStore();
    const ledger = new Ledger(store);
    for (let i = 1; i <= 20; i++) await ledger.learn({ rule: `Rule ${i}` }, { agent: "claude-code" });
    const getAll = store.memoryGetAll.bind(store);
    store.memoryGetAll = async (input) => {
      const page = await getAll(input);
      if (input.page === 1) await ledger.learn({ rule: "Saved while listing" }, { agent: "codex" });
      return page;
    };

    const applicable = await ledger.applicableTo(["a.ts"], { agent: "cursor" });

    expect(applicable).toHaveLength(new Set(applicable.map((hit) => hit.id)).size);
    expect(applicable).toHaveLength(20);
  });
});
