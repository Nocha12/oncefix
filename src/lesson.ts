/** A correction turned into a rule. Stored as plain text in a Meko memory so any agent can read it as is. */
export interface Lesson {
  rule: string;
  why: string;
  /** Globs of files the rule applies to. Empty means everywhere. */
  scope: string[];
  /** Regular expressions that must not appear in added lines. Empty means no automatic check. */
  forbid: string[];
  /** Agent whose session produced the lesson. */
  learnedFrom: string;
}

const HEADER = "[lesson] ";

export function formatLesson(lesson: Lesson): string {
  const lines = [HEADER + lesson.rule];
  if (lesson.why) lines.push(`why: ${lesson.why}`);
  if (lesson.scope.length) lines.push(`scope: ${lesson.scope.join(", ")}`);
  for (const pattern of lesson.forbid) lines.push(`forbid: ${pattern}`);
  if (lesson.learnedFrom) lines.push(`learned-from: ${lesson.learnedFrom}`);
  return lines.join("\n");
}

export function parseLesson(text: string): Lesson | null {
  const [first = "", ...rest] = text.trim().split("\n");
  if (!first.startsWith(HEADER)) return null;
  const lesson: Lesson = { rule: first.slice(HEADER.length).trim(), why: "", scope: [], forbid: [], learnedFrom: "" };
  for (const line of rest) {
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (key === "why") lesson.why = value;
    else if (key === "scope") lesson.scope.push(...value.split(",").map((glob) => glob.trim()).filter(Boolean));
    else if (key === "forbid" && value) lesson.forbid.push(value);
    else if (key === "learned-from") lesson.learnedFrom = value;
  }
  return lesson;
}
