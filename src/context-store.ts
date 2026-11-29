/**
 * The part of a context layer the ledger needs. Method names and inputs follow the Meko MCP tools
 * (memory_add, memory_search, memory_get_all, conversation_create, conversation_add_message, conversation_list,
 * conversation_get, artifact_put, selflearning_status),
 * so the Meko adapter is a thin mapping.
 */
export interface Memory {
  id: string;
  text: string;
}

export interface ContextStore {
  memoryAdd(input: { text: string; agentId: string }): Promise<{ id: string }>;
  /** Best matches first. Memories are shared across agents; agentId only says who asked. */
  memorySearch(input: { query: string; agentId: string; limit: number }): Promise<Memory[]>;
  /** Pages are 1-based. */
  memoryGetAll(input: { agentId: string; page: number; pageSize: number }): Promise<{ memories: Memory[]; totalPages: number }>;
  conversationCreate(input: { agentId: string; title: string }): Promise<{ id: string }>;
  conversationAddMessage(input: {
    conversationId: string;
    agentId: string;
    input: string;
    output: string;
    reasoning: string;
    /** Machine-readable facts about the turn (Meko keeps them with the message). */
    metadata?: Record<string, unknown>;
    /** The 2-4 steps taken for this turn. */
    plan?: string[];
  }): Promise<void>;
  /** artifact_put: keeps a file as-is next to the conversation that made it. */
  artifactPut(input: { agentId: string; conversationId: string; filename: string; contentType: string; content: string }): Promise<{ hash: string }>;
  /** conversation_list: the datapack's conversations, most recently updated first, with the agent that owns each. */
  conversationList(input: { agentId: string; limit: number; offset: number }): Promise<{ conversations: ConversationSummary[]; hasMore: boolean }>;
  /** conversation_get with its turns. Only the owning agent may read a conversation. */
  conversationMessages(input: { conversationId: string; agentId: string }): Promise<ConversationTurn[]>;
  /** Searches the datapack's Self-learning says found little or nothing, most asked first. */
  weakSearches(input: { agentId: string }): Promise<WeakSearch[]>;
}

export interface ConversationSummary {
  id: string;
  agentId: string;
  title: string;
}

export interface ConversationTurn {
  input: string;
  output: string;
  reasoning: string;
  metadata: Record<string, unknown>;
}

export interface WeakSearch {
  /** The Self-learning to-do it belongs to, such as add_context. */
  todo: string;
  search: string;
  count: number;
  detail: string;
}
