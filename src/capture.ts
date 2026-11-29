import { matchesAny } from "./glob";
import type { Lesson } from "./lesson";

/** What happened when a person corrected an agent: the lines the agent wrote, and the lines after the fix. */
export interface Correction {
  rule: string;
  why?: string;
  /** File the correction was made in. */
  path: string;
  before: string;
  after: string;
  /** Globs the lesson applies to. Defaults to the corrected file alone. */
  scope?: string[];
  /** Patterns for the review to block. Without any, one is proposed from what the correction removed. */
  forbid?: string[];
}

export interface CaptureProblem {
  pattern: string;
  problem:
    | "line-break"
    | "outer-space"
    | "invalid-pattern"
    | "slow-pattern"
    | "matches-everything"
    | "matches-corrected-line"
    | "misses-original-line"
    | "invalid-scope"
    | "scope-misses-corrected-file";
  /** The line (or path) that shows the problem. */
  line: string;
}

export type Captured =
  | { ok: true; lesson: Pick<Lesson, "rule" | "why" | "scope" | "forbid">; notes: ("proposed-pattern" | "no-automatic-check")[] }
  | { ok: false; problems: CaptureProblem[] };

const linesOf = (text: string) => text.split(/\r?\n/).filter((line) => line.trim());
const hasLineBreak = (text: string) => /[\r\n]/.test(text);
/** A group that repeats inside and is repeated again, as in `(\w+\s?)+`: it can take minutes on one line that almost matches. */
const NESTED_REPEAT = /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)(?:[+*]|\{\d+,\d*\})/;
const MAX_PATTERN_LENGTH = 200;
const wordsOf = (text: string) => text.match(/[A-Za-z0-9_]+/g) ?? [];

/** Why a pattern must not be saved, judged against the correction it came from. */
function problemWith(pattern: string, before: string[], after: string[]): CaptureProblem | null {
  // The lesson text holds one pattern per line and trims it, so these two would be stored as something else.
  if (hasLineBreak(pattern)) return { pattern, problem: "line-break", line: "" };
  if (pattern !== pattern.trim()) return { pattern, problem: "outer-space", line: "" };
  let expression: RegExp;
  try {
    expression = new RegExp(pattern);
  } catch (error) {
    return { pattern, problem: "invalid-pattern", line: error instanceof Error ? error.message : "" };
  }
  if (pattern.length > MAX_PATTERN_LENGTH || NESTED_REPEAT.test(pattern)) return { pattern, problem: "slow-pattern", line: "" };
  // Judged on its own: a correction that only deleted lines has no corrected line to hold it against.
  if (expression.test("")) return { pattern, problem: "matches-everything", line: "" };
  const corrected = after.find((line) => expression.test(line));
  if (corrected !== undefined) return { pattern, problem: "matches-corrected-line", line: corrected };
  if (!before.some((line) => expression.test(line))) return { pattern, problem: "misses-original-line", line: before[0] ?? "" };
  return null;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\\/]/g, "\\$&");
const bounded = (text: string) => (/^\w/.test(text) ? "\\b" : "") + escape(text) + (/\w$/.test(text) ? "\\b" : "");

/** Runs of neighbouring tokens that carry a word the corrected lines no longer have. */
function removedRuns(before: string[], after: string[]): string[] {
  const kept = new Set(after.flatMap(wordsOf));
  const runs: string[] = [];
  for (const line of before) {
    let run: string[] = [];
    const close = () => {
      if (run.length) runs.push(run.map(bounded).join("\\s+"));
      run = [];
    };
    for (const token of line.trim().split(/\s+/)) {
      if (wordsOf(token).some((word) => !kept.has(word))) run.push(token);
      else close();
    }
    close();
  }
  return [...new Set(runs)];
}

/**
 * Turns a correction into a lesson, or says why it can't be saved as given. A pattern is checked
 * against the correction itself before it reaches the ledger: it has to match what the agent wrote
 * and must not match the fix (`npm install` also matches `pnpm install`).
 */
export function captureLesson(correction: Correction): Captured {
  const before = linesOf(correction.before);
  const after = linesOf(correction.after);
  const problems: CaptureProblem[] = [];

  for (const field of ["rule", "why"] as const) {
    if (hasLineBreak(correction[field] ?? "")) problems.push({ pattern: field, problem: "line-break", line: "" });
  }

  // A diff names files without a leading "./", and the lesson text separates globs with commas.
  const asInDiff = (path: string) => path.trim().replace(/^\.\//, "");
  const path = asInDiff(correction.path);
  const scope = (correction.scope?.length ? correction.scope : [correction.path]).map(asInDiff);
  const unusable = scope.filter((glob) => !glob || glob.includes(",") || hasLineBreak(glob));
  for (const glob of unusable) problems.push({ pattern: glob, problem: "invalid-scope", line: correction.path });
  if (!unusable.length && !matchesAny(path, scope)) {
    problems.push({ pattern: scope.join(", "), problem: "scope-misses-corrected-file", line: correction.path });
  }

  const notes: ("proposed-pattern" | "no-automatic-check")[] = [];
  let forbid = correction.forbid ?? [];
  if (forbid.length) {
    for (const pattern of forbid) {
      const problem = problemWith(pattern, before, after);
      if (problem) problems.push(problem);
    }
  } else {
    // Words removed in several places could each be the mistake or just rewording: leave that choice to the agent.
    const runs = removedRuns(before, after);
    forbid = runs.length === 1 && !problemWith(runs[0]!, before, after) ? runs : [];
    notes.push(forbid.length ? "proposed-pattern" : "no-automatic-check");
  }

  if (problems.length) return { ok: false, problems };
  return { ok: true, lesson: { rule: correction.rule, why: correction.why ?? "", scope, forbid }, notes };
}
