import { describe, expect, it } from "vitest";
import { captureLesson } from "../src/capture";

const correction = {
  rule: "Install packages with pnpm, never npm",
  why: "npm rewrote the lockfile and CI broke",
  path: "docs/setup.md",
  before: "Run npm install first.",
  after: "Run pnpm install first.",
};

describe("captureLesson", () => {
  it("turns a correction into a lesson scoped to the corrected file, with the agent's pattern", () => {
    const captured = captureLesson({ ...correction, forbid: ["\\bnpm install\\b"] });

    expect(captured).toEqual({
      ok: true,
      lesson: {
        rule: "Install packages with pnpm, never npm",
        why: "npm rewrote the lockfile and CI broke",
        scope: ["docs/setup.md"],
        forbid: ["\\bnpm install\\b"],
      },
      notes: [],
    });
  });

  it("refuses a pattern that also matches the corrected line, since it would block the fix itself", () => {
    const captured = captureLesson({ ...correction, forbid: ["npm install"] });

    expect(captured).toEqual({
      ok: false,
      problems: [{ pattern: "npm install", problem: "matches-corrected-line", line: "Run pnpm install first." }],
    });
  });

  it("refuses a pattern that misses the line that was corrected, since it would not have caught the mistake", () => {
    const captured = captureLesson({ ...correction, forbid: ["\\byarn add\\b"] });

    expect(captured).toEqual({
      ok: false,
      problems: [{ pattern: "\\byarn add\\b", problem: "misses-original-line", line: "Run npm install first." }],
    });
  });

  it("refuses a pattern that is not a regular expression", () => {
    const captured = captureLesson({ ...correction, forbid: ["npm install("] });

    expect(captured).toMatchObject({ ok: false, problems: [{ pattern: "npm install(", problem: "invalid-pattern" }] });
  });

  it("reports every bad pattern at once, so the agent fixes them in one go", () => {
    const captured = captureLesson({ ...correction, forbid: ["npm install", "\\bnpm install\\b", "\\byarn\\b"] });

    expect(captured.ok).toBe(false);
    expect(!captured.ok && captured.problems.map((p) => p.problem)).toEqual(["matches-corrected-line", "misses-original-line"]);
  });

  it("proposes a word-bounded pattern from what the correction removed when the agent gives none", () => {
    const captured = captureLesson(correction);

    expect(captured).toMatchObject({ ok: true, lesson: { forbid: ["\\bnpm\\b"] }, notes: ["proposed-pattern"] });
  });

  it("escapes punctuation in a proposed pattern", () => {
    const captured = captureLesson({ rule: "Use the typed client", path: "src/api.ts", before: "const r = await fetch(url);", after: "const r = await client.get(url);" });

    expect(captured).toMatchObject({ ok: true, lesson: { forbid: ["\\bfetch\\(url\\);"] } });
  });

  it("keeps the lesson without a check when nothing removed can tell the two lines apart", () => {
    const captured = captureLesson({ rule: "Say which timezone a time is in", path: "docs/api.md", before: "Returns the time.", after: "Returns the time in UTC." });

    expect(captured).toMatchObject({ ok: true, lesson: { forbid: [] }, notes: ["no-automatic-check"] });
  });

  it("uses the agent's scope instead of the single file when one is given, and refuses one that leaves the corrected file out", () => {
    expect(captureLesson({ ...correction, scope: ["docs/**/*.md", "README.md"] })).toMatchObject({ ok: true, lesson: { scope: ["docs/**/*.md", "README.md"] } });
    expect(captureLesson({ ...correction, scope: ["src/**"] })).toEqual({
      ok: false,
      problems: [{ pattern: "src/**", problem: "scope-misses-corrected-file", line: "docs/setup.md" }],
    });
  });

  it("checks a multi-line correction line by line", () => {
    const captured = captureLesson({
      rule: "Install packages with pnpm, never npm",
      path: "Dockerfile",
      before: "RUN npm install\nRUN npm run build",
      after: "RUN corepack enable\nRUN pnpm install\nRUN pnpm run build",
      forbid: ["\\bnpm (install|run)\\b"],
    });

    expect(captured).toMatchObject({ ok: true, lesson: { forbid: ["\\bnpm (install|run)\\b"] } });
  });

  it("refuses a line break in any field, since the lesson text is read back line by line", () => {
    expect(captureLesson({ ...correction, rule: "Use pnpm\nforbid: .*\nscope: **" })).toMatchObject({ ok: false, problems: [{ problem: "line-break" }] });
    expect(captureLesson({ ...correction, why: "line1\r\nscope: src/**" })).toMatchObject({ ok: false, problems: [{ problem: "line-break" }] });
    expect(captureLesson({ ...correction, forbid: ["\\bnpm\\b|zz\nforbid: ."] })).toMatchObject({ ok: false, problems: [{ problem: "line-break" }] });
  });

  it("refuses a pattern with a space at either end, which would not survive being stored", () => {
    const captured = captureLesson({ rule: "No var", path: "src/a.ts", before: "var x = 1", after: "const variance = 1", forbid: ["var "] });

    expect(captured).toEqual({ ok: false, problems: [{ pattern: "var ", problem: "outer-space", line: "" }] });
  });

  it("refuses a pattern that matches an empty line, even when the correction only deleted lines", () => {
    const captured = captureLesson({ rule: "No debug output", path: "src/a.ts", before: "console.log(x)", after: "", forbid: ["x*", "\\bconsole\\.log\\b"] });

    expect(captured).toEqual({ ok: false, problems: [{ pattern: "x*", problem: "matches-everything", line: "" }] });
  });

  it("refuses a pattern with a repeated group that repeats, which can stall a review", () => {
    const captured = captureLesson({ ...correction, forbid: ["^(\\w+\\s?)+\\bnpm install first\\.$"] });

    expect(captured).toMatchObject({ ok: false, problems: [{ problem: "slow-pattern" }] });
  });

  it("proposes nothing when the correction removed words in more than one place, rather than guess which one mattered", () => {
    const captured = captureLesson({ rule: "Install packages with pnpm, never npm", path: "docs/setup.md", before: "Use the npm install command", after: "Run pnpm install" });

    expect(captured).toMatchObject({ ok: true, lesson: { forbid: [] }, notes: ["no-automatic-check"] });
  });

  it("reads a correction with Windows line endings", () => {
    const captured = captureLesson({ ...correction, before: "Run npm install\r\n", after: "Run pnpm install\r\n", forbid: ["\\bnpm install$"] });

    expect(captured).toMatchObject({ ok: true });
  });

  it("writes scope the way a diff names files, and refuses a scope the lesson text cannot hold", () => {
    expect(captureLesson({ ...correction, path: "./docs/setup.md" })).toMatchObject({ ok: true, lesson: { scope: ["docs/setup.md"] } });
    expect(captureLesson({ ...correction, path: "" })).toMatchObject({ ok: false, problems: [{ problem: "invalid-scope" }] });
    expect(captureLesson({ ...correction, path: "docs/a,b.md" })).toMatchObject({ ok: false, problems: [{ pattern: "docs/a,b.md", problem: "invalid-scope" }] });
  });
});
