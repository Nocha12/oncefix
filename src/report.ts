import type { ContextStore } from "./context-store";

export interface LessonRow {
  lesson: string;
  rule: string;
  learnedFrom: string;
  /** Review turns this lesson blocked. */
  blocks: number;
  /** Every agent it blocked, sorted. */
  agents: string[];
  /** Blocks of agents other than the one it was learned from: one agent's correction saving another. Zero when the origin is unknown. */
  savedOthers: number;
}

export interface TeamReport {
  reviews: number;
  blocked: number;
  lessons: LessonRow[];
  /** Review conversations with no turn yet: Meko writes turns asynchronously, so a review can take a moment to appear. */
  pending: number;
  /** Review conversations Meko would not hand back. */
  unreadable: number;
  /** More conversations were left unread: the report covers the most recent ones only. */
  truncated: boolean;
}

const PAGE = 50;
const MAX_PAGES = 20;

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * Reads oncefix's own review turns back out of the datapack's conversations (their metadata says what each
 * blocked) and counts, per lesson, how often it stopped an agent that had not taught it. `limit` is the number
 * of most recent reviews to read; other conversations in the datapack are paged past.
 */
export async function teamReport(store: ContextStore, by: { agent: string; limit: number }): Promise<TeamReport> {
  const rows = new Map<string, LessonRow & { agentSet: Set<string> }>();
  let reviews = 0;
  let blocked = 0;
  let pending = 0;
  let unreadable = 0;
  let truncated = false;
  let seen = 0;
  for (let page = 0, more = true; more; page++) {
    if (page === MAX_PAGES) {
      truncated = true;
      break;
    }
    const listed = await store.conversationList({ agentId: by.agent, limit: PAGE, offset: page * PAGE });
    more = listed.hasMore;
    const candidates = listed.conversations.filter((c) => c.title.startsWith("Review of"));
    for (const [i, conversation] of candidates.entries()) {
      if (seen === by.limit) {
        truncated = more || i < candidates.length;
        more = false;
        break;
      }
      seen++;
      let turns;
      try {
        turns = await store.conversationMessages({ conversationId: conversation.id, agentId: conversation.agentId });
      } catch {
        unreadable++;
        continue;
      }
      if (!turns.length) pending++;
      for (const { metadata } of turns) {
        if (metadata.oncefix !== "review") continue;
        reviews++;
        const agent = text(metadata.agent) || conversation.agentId;
        if (metadata.verdict === "block") blocked++;
        const hits = Array.isArray(metadata.blocked) ? metadata.blocked.filter(isRecord) : [];
        for (const hit of hits) {
          const id = text(hit.lesson);
          if (!id) continue;
          const row = rows.get(id) ?? { lesson: id, rule: text(hit.rule), learnedFrom: text(hit.learned_from), blocks: 0, agents: [], savedOthers: 0, agentSet: new Set<string>() };
          row.blocks++;
          row.agentSet.add(agent);
          if (row.learnedFrom && agent !== row.learnedFrom) row.savedOthers++;
          rows.set(id, row);
        }
      }
    }
  }
  const lessons = [...rows.values()]
    .map(({ agentSet, ...row }) => ({ ...row, agents: [...agentSet].sort() }))
    .sort((a, b) => b.savedOthers - a.savedOthers || b.blocks - a.blocks);
  return { reviews, blocked, lessons, pending, unreadable, truncated };
}
