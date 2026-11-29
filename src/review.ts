import type { ContextStore } from "./context-store";
import { readDiff } from "./diff";
import { matchesAny } from "./glob";
import type { Ledger } from "./ledger";

export interface Finding {
  lessonId: string;
  rule: string;
  why: string;
  learnedFrom: string;
  path: string;
  line: number;
  text: string;
}

export interface Review {
  verdict: "pass" | "block";
  findings: Finding[];
  /** Applicable lessons with no automatic check: the agent has to confirm these itself. */
  toConfirm: { lessonId: string; rule: string }[];
  /** Where the trace of this decision is stored. */
  conversationId: string;
  /** Content hash of the audit report kept as an artifact in that conversation; empty when it could not be stored. */
  artifact: string;
  /** What could not be written to the context. The verdict stands either way: a lost trace must not turn a block into a pass. */
  traceProblems: string[];
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

const PLAN = [
  "Read every team lesson whose files cover the change",
  "Check each added line against the lessons' forbid patterns",
  "Block on a match and cite the lesson and the agent it was learned from",
];

/** The audit report a person reads later: what was checked, what decided, and where each lesson came from. */
const auditReport = (input: {
  agent: string;
  paths: string[];
  verdict: string;
  lessons: { id: string; lesson: { rule: string; learnedFrom: string; forbid: string[] } }[];
  findings: Finding[];
  conversationId: string;
}) =>
  [
    `# oncefix review: ${input.verdict}`,
    "",
    `- Agent: ${input.agent}`,
    `- Files: ${input.paths.join(", ") || "none"}`,
    `- Trace: Meko conversation ${input.conversationId}`,
    "",
    "## Lines that repeat a team lesson",
    "",
    ...(input.findings.length
      ? input.findings.map((f) => `- \`${f.path}:${f.line}\` \`${f.text.trim()}\` breaks "${f.rule}" [${f.lessonId}], learned from ${f.learnedFrom || "unknown"}${f.why ? `, because ${f.why}` : ""}`)
      : ["- none"]),
    "",
    "## Lessons consulted",
    "",
    ...(input.lessons.length
      ? input.lessons.map(({ id, lesson }) => `- "${lesson.rule}" [${id}], learned from ${lesson.learnedFrom || "unknown"}${lesson.forbid.length ? "" : " (no automatic check)"}`)
      : ["- none"]),
    "",
  ].join("\n");

const toMatcher = (pattern: string): ((text: string) => boolean) => {
  try {
    const expression = new RegExp(pattern);
    return (text) => expression.test(text);
  } catch {
    return (text) => text.includes(pattern);
  }
};

/** Checks a change against the team's lessons and records why it passed or was blocked. */
export class Reviewer {
  constructor(
    private readonly ledger: Ledger,
    private readonly store: ContextStore,
  ) {}

  async review(change: { diff: string; agent: string }): Promise<Review> {
    const { paths, added } = readDiff(change.diff);
    const lessons = await this.ledger.applicableTo(paths, { agent: change.agent });

    const findings: Finding[] = [];
    for (const { id, lesson } of lessons) {
      const matchers = lesson.forbid.map(toMatcher);
      for (const line of added) {
        if (lesson.scope.length && !matchesAny(line.path, lesson.scope)) continue;
        if (!matchers.some((matches) => matches(line.text))) continue;
        findings.push({ lessonId: id, rule: lesson.rule, why: lesson.why, learnedFrom: lesson.learnedFrom, ...line });
      }
    }
    findings.sort((a, b) => paths.indexOf(a.path) - paths.indexOf(b.path) || a.line - b.line);

    const toConfirm = lessons
      .filter(({ lesson }) => lesson.forbid.length === 0)
      .map(({ id, lesson }) => ({ lessonId: id, rule: lesson.rule }));
    const verdict = findings.length ? "block" : "pass";

    const traceProblems: string[] = [];
    let conversationId = "";
    let artifact = "";
    try {
      ({ id: conversationId } = await this.store.conversationCreate({
      agentId: change.agent,
      title: `Review of ${paths.join(", ") || "an empty change"}`,
      }));
    } catch (error) {
      traceProblems.push(`trace not stored: ${reason(error)}`);
      return { verdict, findings, toConfirm, conversationId, artifact, traceProblems };
    }
    try {
      await this.store.conversationAddMessage({
      conversationId,
      agentId: change.agent,
      input: `Review change by ${change.agent} to: ${paths.join(", ")}`,
      output: findings.length
        ? `block: ${findings.length} added line(s) break a team lesson`
        : `pass: no added line breaks a team lesson (${lessons.length} consulted)`,
      reasoning: [
        "Lessons consulted:",
        ...lessons.map(({ id, lesson }) => `- ${id} "${lesson.rule}" (learned from ${lesson.learnedFrom || "unknown"})`),
        "Lines that break a lesson:",
        ...(findings.length
          ? findings.map((f) => `- ${f.path}:${f.line} breaks ${f.lessonId} (learned from ${f.learnedFrom || "unknown"}): ${f.text.trim()}`)
          : ["- none"]),
        "Left for the agent to confirm:",
        ...(toConfirm.length ? toConfirm.map((c) => `- ${c.lessonId} "${c.rule}"`) : ["- none"]),
      ].join("\n"),
      metadata: {
        oncefix: "review",
        verdict,
        agent: change.agent,
        consulted: lessons.map(({ id }) => id),
        blocked: lessons.flatMap(({ id, lesson }) => {
          const lines = findings.filter((f) => f.lessonId === id).length;
          return lines ? [{ lesson: id, rule: lesson.rule, learned_from: lesson.learnedFrom, lines }] : [];
        }),
      },
      plan: PLAN,
      });
    } catch (error) {
      traceProblems.push(`trace not stored: ${reason(error)}`);
    }
    try {
      ({ hash: artifact } = await this.store.artifactPut({
      agentId: change.agent,
      conversationId,
      filename: `oncefix-review-${conversationId}.md`,
      contentType: "text/markdown",
      content: auditReport({ agent: change.agent, paths, verdict, lessons, findings, conversationId }),
      }));
    } catch (error) {
      traceProblems.push(`audit report not stored: ${reason(error)}`);
    }

    return { verdict, findings, toConfirm, conversationId, artifact, traceProblems };
  }
}
