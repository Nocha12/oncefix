import { describe, expect, it } from "vitest";
import { formatLesson, parseLesson } from "../src/lesson";

describe("lesson text", () => {
  it("reads a lesson an agent or a person wrote by hand into memory", () => {
    const text = [
      "[lesson] Install packages with pnpm, never npm",
      "why: npm rewrote the lockfile and CI broke",
      "scope: package.json, docs/**/*.md",
      "forbid: npm install",
      "learned-from: claude-code",
    ].join("\n");

    expect(parseLesson(text)).toEqual({
      rule: "Install packages with pnpm, never npm",
      why: "npm rewrote the lockfile and CI broke",
      scope: ["package.json", "docs/**/*.md"],
      forbid: ["npm install"],
      learnedFrom: "claude-code",
    });
  });

  it("treats ordinary memories as not lessons", () => {
    expect(parseLesson("The user prefers dark mode")).toBeNull();
  });

  it("writes a lesson that reads back the same", () => {
    const lesson = {
      rule: "Dates are stored in UTC",
      why: "A report showed yesterday's orders as today's",
      scope: ["src/**/*.ts"],
      forbid: ["new Date\\(\\)\\.getHours", "toLocaleDateString"],
      learnedFrom: "codex",
    };
    expect(parseLesson(formatLesson(lesson))).toEqual(lesson);
  });

  it("keeps a lesson with only a rule: it applies everywhere and has no automatic check", () => {
    expect(parseLesson("[lesson] Explain the trade-off in the PR description")).toEqual({
      rule: "Explain the trade-off in the PR description",
      why: "",
      scope: [],
      forbid: [],
      learnedFrom: "",
    });
  });
});
