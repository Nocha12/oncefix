import { captureLesson, type CaptureProblem, type Correction } from "./capture";
import type { ContextStore, Memory } from "./context-store";
import { matchesAny } from "./glob";
import { formatLesson, parseLesson, type Lesson } from "./lesson";

export interface LessonHit {
  /** Memory id in the store: what a decision trace cites. */
  id: string;
  lesson: Lesson;
}

export type NewLesson = Pick<Lesson, "rule"> & Partial<Omit<Lesson, "rule" | "learnedFrom">>;

const PAGE_SIZE = 20;

const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((item, i) => item === b[i]);
const sameLesson = (a: Lesson, b: Lesson | null) =>
  !!b && a.rule === b.rule && a.why === b.why && a.learnedFrom === b.learnedFrom && sameList(a.scope, b.scope) && sameList(a.forbid, b.forbid);

const toHits = (memories: Memory[]): LessonHit[] =>
  memories.flatMap((memory) => {
    const lesson = parseLesson(memory.text);
    return lesson ? [{ id: memory.id, lesson }] : [];
  });

/** Team lessons kept in a shared context store: any agent writes one, every agent reads all. */
export class Ledger {
  constructor(private readonly store: ContextStore) {}

  async learn(lesson: NewLesson, by: { agent: string }): Promise<LessonHit> {
    const full: Lesson = { why: "", scope: [], forbid: [], ...lesson, learnedFrom: by.agent };
    // The text is all that is stored. A line break, a comma in a glob or a padded pattern would come back as a different lesson.
    const text = formatLesson(full);
    if (!sameLesson(full, parseLesson(text))) throw new Error(`Lesson "${full.rule.slice(0, 60)}" would not read back as written`);
    const { id } = await this.store.memoryAdd({ text, agentId: by.agent });
    return { id, lesson: full };
  }

  /** Saves the lesson a correction teaches, unless its patterns disagree with the correction itself. Nothing is saved on a refusal. */
  async learnFrom(
    correction: Correction,
    by: { agent: string },
  ): Promise<{ ok: true; hit: LessonHit; notes: string[] } | { ok: false; problems: CaptureProblem[] }> {
    const captured = captureLesson(correction);
    if (!captured.ok) return captured;
    return { ok: true, hit: await this.learn(captured.lesson, by), notes: captured.notes };
  }

  /** Lessons relevant to what the agent is about to do. */
  async recall(input: { task: string; agent: string; limit?: number }): Promise<LessonHit[]> {
    return toHits(await this.store.memorySearch({ query: input.task, agentId: input.agent, limit: input.limit ?? 5 }));
  }

  /** Every lesson whose scope covers at least one of the paths. A review must not depend on search wording. */
  async applicableTo(paths: string[], by: { agent: string }): Promise<LessonHit[]> {
    // Newest first, so a lesson saved while this runs pushes one onto the next page: keep each id once.
    const byId = new Map<string, LessonHit>();
    for (let page = 1, totalPages = 1; page <= totalPages; page++) {
      const result = await this.store.memoryGetAll({ agentId: by.agent, page, pageSize: PAGE_SIZE });
      totalPages = result.totalPages;
      for (const hit of toHits(result.memories)) if (!byId.has(hit.id)) byId.set(hit.id, hit);
    }
    return [...byId.values()].filter(({ lesson }) => lesson.scope.length === 0 || paths.some((path) => matchesAny(path, lesson.scope)));
  }
}
