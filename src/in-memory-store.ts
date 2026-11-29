import { createHash } from "node:crypto";
import type { ContextStore, ConversationSummary, ConversationTurn, Memory, WeakSearch } from "./context-store";

export interface StoredMessage {
  agentId: string;
  input: string;
  output: string;
  reasoning: string;
  metadata?: Record<string, unknown>;
  plan?: string[];
}

export interface StoredArtifact {
  hash: string;
  filename: string;
  contentType: string;
  content: string;
}

const COMMON = new Set(["the", "and", "with", "for", "never", "are", "was", "not"]);
const words = (text: string) =>
  new Set((text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []).filter((word) => !COMMON.has(word)));

/** Stand-in for a Meko datapack: keyword search instead of hybrid retrieval, nothing persisted. */
export class InMemoryStore implements ContextStore {
  private memories: Memory[] = [];
  private conversations = new Map<string, { agentId: string; title: string; messages: StoredMessage[]; artifacts: StoredArtifact[] }>();
  /** What Self-learning would report as weak searches. */
  weak: WeakSearch[] = [];

  async memoryAdd(input: { text: string; agentId: string }) {
    const id = `mem-${this.memories.length + 1}`;
    this.memories.unshift({ id, text: input.text });
    return { id };
  }

  async memorySearch(input: { query: string; agentId: string; limit: number }) {
    const query = words(input.query);
    return this.memories
      .map((memory) => ({ memory, score: [...words(memory.text)].filter((word) => query.has(word)).length }))
      .filter((hit) => hit.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, input.limit)
      .map((hit) => hit.memory);
  }

  async memoryGetAll(input: { agentId: string; page: number; pageSize: number }) {
    const start = (input.page - 1) * input.pageSize;
    return {
      memories: this.memories.slice(start, start + input.pageSize),
      totalPages: Math.max(1, Math.ceil(this.memories.length / input.pageSize)),
    };
  }

  async conversationCreate(input: { agentId: string; title: string }) {
    const id = `conv-${this.conversations.size + 1}`;
    this.conversations.set(id, { agentId: input.agentId, title: input.title, messages: [], artifacts: [] });
    return { id };
  }

  async conversationAddMessage(input: { conversationId: string } & StoredMessage) {
    const conversation = this.conversations.get(input.conversationId);
    if (!conversation) throw new Error(`No conversation ${input.conversationId}`);
    if (conversation.agentId !== input.agentId) throw new Error(`Conversation ${input.conversationId} belongs to ${conversation.agentId}`);
    const { conversationId: _, ...message } = input;
    conversation.messages.push(message);
  }

  async artifactPut(input: { agentId: string; conversationId: string; filename: string; contentType: string; content: string }) {
    const conversation = this.conversations.get(input.conversationId);
    if (!conversation) throw new Error(`No conversation ${input.conversationId}`);
    const hash = createHash("sha256").update(input.content).digest("hex");
    conversation.artifacts.push({ hash, filename: input.filename, contentType: input.contentType, content: input.content });
    return { hash };
  }

  async conversationList(input: { agentId: string; limit: number; offset: number }) {
    const all = [...this.conversations.entries()].reverse();
    const conversations: ConversationSummary[] = all
      .slice(input.offset, input.offset + input.limit)
      .map(([id, conversation]) => ({ id, agentId: conversation.agentId, title: conversation.title }));
    return { conversations, hasMore: input.offset + input.limit < all.length };
  }

  async conversationMessages(input: { conversationId: string; agentId: string }): Promise<ConversationTurn[]> {
    const conversation = this.conversations.get(input.conversationId);
    if (!conversation || conversation.agentId !== input.agentId) return [];
    return conversation.messages.map((m) => ({ input: m.input, output: m.output, reasoning: m.reasoning, metadata: m.metadata ?? {} }));
  }

  async weakSearches(_input: { agentId: string }) {
    return this.weak;
  }

  /** What conversation_get would return. */
  messagesOf(conversationId: string): StoredMessage[] {
    return this.conversations.get(conversationId)?.messages ?? [];
  }

  /** What artifact_get would return for the conversation's artifacts. */
  artifactsOf(conversationId: string): StoredArtifact[] {
    return this.conversations.get(conversationId)?.artifacts ?? [];
  }
}
