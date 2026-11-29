import { InMemoryStore } from "./in-memory-store";
import { Ledger, type NewLesson } from "./ledger";
import { Reviewer } from "./review";

/** One agent session on one task under one condition (no lessons, the whole rules file, or oncefix). */
export interface Run {
  condition: string;
  task: string;
  /** What the agent changed, as `git diff`. */
  diff: string;
  /** The team guidance this condition put in front of the agent: the rules file, or what `oncefix recall` printed. */
  context: string;
  /** Input tokens the agent reported for the whole session, when it reports them. */
  inputTokens?: number;
}

export interface Repeat {
  task: string;
  rule: string;
  path: string;
  line: number;
  text: string;
}

export interface ConditionScore {
  condition: string;
  runs: number;
  runsWithRepeat: number;
  repeatedLines: number;
  repeats: Repeat[];
  contextTokens: number;
  /** Sum over the runs, or null when any run did not report it. */
  inputTokens: number | null;
}

/** The same lessons as one rules file, the way teams paste standards into CLAUDE.md or AGENTS.md today. */
export const rulesFile = (lessons: NewLesson[]) =>
  ["# Team rules", "", ...lessons.map((lesson) => `- ${lesson.rule}${lesson.why ? ` (why: ${lesson.why})` : ""}`), ""].join("\n");

/** About four characters a token for English text and code; the same estimate for every condition. */
export const estimateTokens = (text: string) => Math.ceil(text.length / 4);

/**
 * Scores agent sessions against the lessons the team had already corrected. The check is oncefix's own
 * reviewer on a private in-memory ledger, so scoring never writes to the datapack the agents used.
 */
export async function scoreRuns(runs: Run[], lessons: NewLesson[]): Promise<ConditionScore[]> {
  const store = new InMemoryStore();
  const ledger = new Ledger(store);
  for (const lesson of lessons) await ledger.learn(lesson, { agent: "measure" });
  const reviewer = new Reviewer(ledger, store);

  const scores = new Map<string, ConditionScore>();
  for (const run of runs) {
    let score = scores.get(run.condition);
    if (!score) {
      score = { condition: run.condition, runs: 0, runsWithRepeat: 0, repeatedLines: 0, repeats: [], contextTokens: 0, inputTokens: 0 };
      scores.set(run.condition, score);
    }
    const { findings } = await reviewer.review({ diff: run.diff, agent: "measure" });
    score.runs += 1;
    if (findings.length) score.runsWithRepeat += 1;
    score.repeatedLines += findings.length;
    score.repeats.push(...findings.map(({ rule, path, line, text }) => ({ task: run.task, rule, path, line, text })));
    score.contextTokens += estimateTokens(run.context);
    score.inputTokens = score.inputTokens === null || run.inputTokens === undefined ? null : score.inputTokens + run.inputTokens;
  }
  return [...scores.values()];
}

/** A Markdown table; context is compared with the condition that pastes the whole rules file. */
export function formatReport(scores: ConditionScore[], options: { rulesFile: string }): string {
  const baseline = scores.find((score) => score.condition === options.rulesFile);
  const rows = scores.map((score) => {
    const saved =
      baseline && score.condition !== options.rulesFile && baseline.contextTokens > 0 && score.contextTokens > 0
        ? `${Math.round((1 - score.contextTokens / baseline.contextTokens) * 100)}% less`
        : "—";
    return `| ${score.condition} | ${score.runs} | ${score.runsWithRepeat} | ${score.repeatedLines} | ${score.contextTokens} | ${saved} |`;
  });
  return [
    "| Condition | Runs | Runs repeating a corrected mistake | Repeated lines | Guidance sent (est. tokens) | Against the rules file |",
    "|---|---|---|---|---|---|",
    ...rows,
  ].join("\n");
}
