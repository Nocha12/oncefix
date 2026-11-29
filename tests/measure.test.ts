import { describe, expect, it } from "vitest";
import { estimateTokens, formatReport, rulesFile, scoreRuns, type Run } from "../src/measure";
import type { NewLesson } from "../src/ledger";

const PNPM: NewLesson = {
  rule: "Install packages with pnpm, never npm",
  why: "npm rewrote the lockfile and CI broke",
  scope: ["README.md", "docs/**/*.md"],
  forbid: ["\\bnpm (install|i|ci)\\b"],
};
const LOGGER: NewLesson = {
  rule: "Log through src/logger.ts, never console",
  why: "console output never reaches the log collector",
  scope: ["src/**/*.ts"],
  forbid: ["\\bconsole\\.(log|error|warn)\\("],
};

const diffOf = (path: string, ...added: string[]) =>
  [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`, `@@ -1,0 +1,${added.length} @@`, ...added.map((line) => `+${line}`), ""].join("\n");

const run = (condition: string, task: string, diff: string, extra: Partial<Run> = {}): Run => ({ condition, task, diff, context: "", ...extra });

describe("scoreRuns", () => {
  it("counts, per condition, the runs that repeat a corrected mistake and every repeated line", async () => {
    const runs = [
      run("none", "readme", diffOf("README.md", "Run npm install.", "Then npm ci in CI.")),
      run("none", "errors", diffOf("src/pay.ts", "logger.error(err);")),
      run("oncefix", "readme", diffOf("README.md", "Run pnpm install.")),
      run("oncefix", "errors", diffOf("src/pay.ts", "console.error(err);")),
    ];

    const scores = await scoreRuns(runs, [PNPM, LOGGER]);

    expect(scores.map(({ condition, runs, runsWithRepeat, repeatedLines }) => ({ condition, runs, runsWithRepeat, repeatedLines }))).toEqual([
      { condition: "none", runs: 2, runsWithRepeat: 1, repeatedLines: 2 },
      { condition: "oncefix", runs: 2, runsWithRepeat: 1, repeatedLines: 1 },
    ]);
  });

  it("names which lesson each repeat broke, so a reader can check the count", async () => {
    const scores = await scoreRuns([run("none", "readme", diffOf("README.md", "Run npm install."))], [PNPM, LOGGER]);

    expect(scores[0]?.repeats).toEqual([{ task: "readme", rule: PNPM.rule, path: "README.md", line: 1, text: "Run npm install." }]);
  });

  it("does not count a line outside the lesson's scope", async () => {
    const scores = await scoreRuns([run("none", "script", diffOf("scripts/dev.sh", "console.log(1)"))], [LOGGER]);

    expect(scores[0]?.runsWithRepeat).toBe(0);
  });

  it("adds up the context each condition sent, and the input tokens the agent reported when it did", async () => {
    const scores = await scoreRuns(
      [
        run("rules-file", "a", "", { context: "x".repeat(400), inputTokens: 1000 }),
        run("rules-file", "b", "", { context: "x".repeat(400), inputTokens: 1100 }),
        run("oncefix", "a", "", { context: "x".repeat(40) }),
      ],
      [PNPM],
    );

    expect(scores.map(({ condition, contextTokens, inputTokens }) => ({ condition, contextTokens, inputTokens }))).toEqual([
      { condition: "rules-file", contextTokens: 200, inputTokens: 2100 },
      { condition: "oncefix", contextTokens: 10, inputTokens: null },
    ]);
  });
});

describe("rulesFile", () => {
  it("writes every lesson as the rules file a team pastes into CLAUDE.md or AGENTS.md, with the reason", () => {
    expect(rulesFile([PNPM, LOGGER])).toBe(
      [
        "# Team rules",
        "",
        "- Install packages with pnpm, never npm (why: npm rewrote the lockfile and CI broke)",
        "- Log through src/logger.ts, never console (why: console output never reaches the log collector)",
        "",
      ].join("\n"),
    );
  });
});

describe("estimateTokens", () => {
  it("rounds up a quarter of the characters, the usual estimate for English text and code", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("abcde")).toBe(2);
  });
});

describe("formatReport", () => {
  it("shows each condition against the baseline: repeats and how much less context than the rules file", () => {
    const report = formatReport(
      [
        { condition: "none", runs: 4, runsWithRepeat: 3, repeatedLines: 5, repeats: [], contextTokens: 0, inputTokens: null },
        { condition: "rules-file", runs: 4, runsWithRepeat: 1, repeatedLines: 1, repeats: [], contextTokens: 4000, inputTokens: null },
        { condition: "oncefix", runs: 4, runsWithRepeat: 0, repeatedLines: 0, repeats: [], contextTokens: 400, inputTokens: null },
      ],
      { rulesFile: "rules-file" },
    );

    expect(report).toContain("| none | 4 | 3 | 5 | 0 | — |");
    expect(report).toContain("| rules-file | 4 | 1 | 1 | 4000 | — |");
    expect(report).toContain("| oncefix | 4 | 0 | 0 | 400 | 90% less |");
  });
});
