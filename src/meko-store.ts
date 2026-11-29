import type { ContextStore, ConversationSummary, ConversationTurn, Memory, WeakSearch } from "./context-store";

export interface MekoOptions {
  /** A local Meko (`http://127.0.0.1:7777`) or Meko Cloud's MCP host (`https://mcp.mekodata.ai`). */
  baseUrl: string;
  /** Where the REST API lives when it is not on `baseUrl`. Meko Cloud's is `https://api.mekodata.ai`, found on its own. */
  restUrl?: string;
  token: string;
  datapackId: string;
  fetch?: typeof globalThis.fetch;
}

/** Meko said no: a tool's in-band `{error, detail}`, a REST `{error: {code, message}}`, or a transport failure. */
export class MekoError extends Error {
  constructor(
    readonly code: string,
    detail: string,
  ) {
    super(`Meko ${code}: ${detail}`);
    this.name = "MekoError";
  }
}

const TIMEOUT_MS = 15_000;
/** A URL can carry a user and password; errors end up in hook logs. */
const withoutCredentials = (url: string) => {
  try {
    const parsed = new URL(url);
    parsed.username = "";
    parsed.password = "";
    return parsed.origin;
  } catch {
    return "the configured URL";
  }
};
const CLOUD_MCP = "https://mcp.mekodata.ai";
const CLOUD_REST = "https://api.mekodata.ai";
const trimmed = (url: string) => url.replace(/\/+$/, "");
/** Meko's docs print the MCP URL with `/mcp`; the store adds that itself. */
const server = (url: string) => trimmed(url).replace(/\/mcp$/, "");
const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
};
/** Meko Cloud's REST docs say a request without one is refused. */
const USER_AGENT = "oncefix/0.1.0";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * Meko Cloud answers MCP calls as a server-sent event stream. The reply is the event that carries a
 * JSON-RPC result or error; anything before it (progress, log notifications) is skipped.
 */
const replyIn = (stream: string, id: unknown): unknown => {
  const events = stream.replace(/\r\n?/g, "\n").split(/\n\n+/);
  const messages = events
    .map((event) =>
      event
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).replace(/^ /, ""))
        .join("\n"),
    )
    .filter(Boolean)
    .flatMap((data) => {
      // A keepalive or other non-JSON event is not the reply.
      try {
        return [JSON.parse(data) as unknown];
      } catch {
        return [];
      }
    });
  return messages.find((message) => isRecord(message) && message.id === id && ("result" in message || "error" in message));
};

/**
 * Reads an event stream only until it holds the reply to request `id`, then lets go: the MCP spec lets a
 * server keep the stream open after answering, and waiting for it to close would hold every call to the timeout.
 */
const readReply = async (response: Response, id: unknown): Promise<unknown> => {
  if (!response.body) return replyIn(await response.text(), id);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let stream = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      stream += done ? decoder.decode() : decoder.decode(value, { stream: true });
      // Only whole events count: one cut mid-way has no blank line after it yet.
      const lines = stream.replace(/\r\n?/g, "\n");
      const whole = done ? lines : lines.slice(0, lines.lastIndexOf("\n\n") + 2);
      const reply = replyIn(whole, id);
      if (reply !== undefined || done) return reply;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
};

/**
 * A Meko datapack as the ledger's store. Tools go through MCP at `/mcp`; the full memory list goes
 * through REST, because `memory_get_all` returns the 20 newest and takes no page.
 *
 * Meko wants a conversation id on nearly every tool and lets only the agent that opened a
 * conversation write to it, so each agent gets one session conversation (`session_id` makes
 * `conversation_create` return the same one every time).
 */
export class MekoStore implements ContextStore {
  private readonly fetch: typeof globalThis.fetch;
  private readonly sessions = new Map<string, Promise<string>>();
  private readonly mcpUrl: string;
  private readonly restUrl: string;

  constructor(private readonly options: MekoOptions) {
    this.fetch = options.fetch ?? globalThis.fetch;
    this.mcpUrl = server(options.baseUrl);
    this.restUrl = trimmed(options.restUrl ?? (originOf(this.mcpUrl) === CLOUD_MCP ? CLOUD_REST : this.mcpUrl));
  }

  async memoryAdd(input: { text: string; agentId: string }) {
    const reply = await this.tool("memory_add", input.agentId, {
      conversation_id: await this.sessionOf(input.agentId),
      text: input.text,
    });
    const [added] = Array.isArray(reply.results) ? reply.results : [];
    if (!isRecord(added) || !text(added.id)) throw new MekoError("unexpected_reply", "memory_add returned no memory id");
    return { id: text(added.id) };
  }

  /** `context_search` (memories and the knowledge base together) is what the prompt hook uses. */
  async memorySearch(input: { query: string; agentId: string; limit: number }) {
    const reply = await this.tool("context_search", input.agentId, {
      conversation_id: await this.sessionOf(input.agentId),
      query: input.query,
      limit: input.limit,
    });
    // Meko leaves a source null when it could not run it. That is not the same as finding no lesson.
    if (!isRecord(reply.results) || !Array.isArray(reply.results.memory)) {
      throw new MekoError("memory_search_unavailable", "context_search returned no memory results");
    }
    const memories = reply.results.memory;
    return memories.filter(isRecord).map((hit): Memory => ({ id: text(hit.id), text: text(hit.memory) }));
  }

  async memoryGetAll(input: { agentId: string; page: number; pageSize: number }) {
    const query = new URLSearchParams({ datapack_id: this.options.datapackId, page: String(input.page), page_size: String(input.pageSize) });
    const data = await this.rest(`/memories?${query}`);
    const memories = Array.isArray(data.memories) ? data.memories : [];
    return {
      memories: memories.filter(isRecord).map((row): Memory => ({ id: text(row.id), text: text(row.data) })),
      totalPages: typeof data.total_pages === "number" ? data.total_pages : 1,
    };
  }

  async conversationCreate(input: { agentId: string; title: string }) {
    const reply = await this.tool("conversation_create", input.agentId, { title: input.title });
    if (!text(reply.id)) throw new MekoError("unexpected_reply", "conversation_create returned no id");
    return { id: text(reply.id) };
  }

  async conversationAddMessage(input: {
    conversationId: string;
    agentId: string;
    input: string;
    output: string;
    reasoning: string;
    metadata?: Record<string, unknown>;
    plan?: string[];
  }) {
    await this.tool("conversation_add_message", input.agentId, {
      conversation_id: input.conversationId,
      input: input.input,
      output: input.output,
      reasoning: input.reasoning,
      // Meko takes metadata as a JSON string and hands it back as an object.
      ...(input.metadata ? { metadata: JSON.stringify(input.metadata) } : {}),
      ...(input.plan?.length ? { plan: input.plan } : {}),
    });
  }

  async artifactPut(input: { agentId: string; conversationId: string; filename: string; contentType: string; content: string }) {
    const reply = await this.tool("artifact_put", input.agentId, {
      conversation_id: input.conversationId,
      filename: input.filename,
      content_type: input.contentType,
      content_base64: Buffer.from(input.content, "utf8").toString("base64"),
    });
    if (!text(reply.content_hash)) throw new MekoError("unexpected_reply", "artifact_put returned no content hash");
    return { hash: text(reply.content_hash) };
  }

  async conversationList(input: { agentId: string; limit: number; offset: number }) {
    const reply = await this.tool("conversation_list", input.agentId, { limit: input.limit, offset: input.offset });
    const rows = Array.isArray(reply.conversations) ? reply.conversations.filter(isRecord) : [];
    const conversations: ConversationSummary[] = rows
      .map((row) => ({ id: text(row.id), agentId: text(row.agent_id), title: text(row.title) }))
      .filter((row) => row.id);
    return { conversations, hasMore: reply.has_more === true };
  }

  async conversationMessages(input: { conversationId: string; agentId: string }): Promise<ConversationTurn[]> {
    const reply = await this.tool("conversation_get", input.agentId, { conversation_id: input.conversationId, include_messages: true });
    const rows = Array.isArray(reply.messages) ? reply.messages.filter(isRecord) : [];
    return rows.map((row) => ({
      input: text(row.input),
      output: text(row.output),
      reasoning: text(row.reasoning),
      metadata: isRecord(row.metadata) ? row.metadata : {},
    }));
  }

  /** The searches behind Self-learning's open "add context" and "clarify prompts" to-dos. */
  async weakSearches(input: { agentId: string }): Promise<WeakSearch[]> {
    // Cloud wants a conversation id here although the schema says optional. The agent's session conversation is
    // reused (session_id dedup), so asking again does not add conversations.
    const reply = await this.tool("selflearning_status", undefined, { conversation_id: await this.sessionOf(input.agentId) });
    const todos = Array.isArray(reply.todos) ? reply.todos.filter(isRecord) : [];
    return todos
      .filter((todo) => todo.state === "todo" && (todo.id === "add_context" || todo.id === "clarify_prompts"))
      .flatMap((todo) =>
        (Array.isArray(todo.examples) ? todo.examples.filter(isRecord) : []).map((example) => ({
          todo: text(todo.id),
          search: text(example.label),
          count: typeof example.count === "number" ? example.count : 1,
          detail: text(example.detail),
        })),
      )
      .filter((gap) => gap.search)
      .sort((a, b) => b.count - a.count);
  }

  private sessionOf(agentId: string): Promise<string> {
    let session = this.sessions.get(agentId);
    if (!session) {
      session = this.tool("conversation_create", agentId, { session_id: `oncefix:${agentId}` }).then((reply) => {
        if (!text(reply.id)) throw new MekoError("unexpected_reply", "conversation_create returned no id");
        return text(reply.id);
      });
      session.catch(() => this.sessions.delete(agentId));
      this.sessions.set(agentId, session);
    }
    return session;
  }

  /** `agentId` undefined leaves agent_id out: a few tools (selflearning_status) refuse it. */
  private async tool(name: string, agentId: string | undefined, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    const body = await this.send(this.mcpUrl, "/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: { datapack_id: this.options.datapackId, ...(agentId === undefined ? {} : { agent_id: agentId }), ...args } },
      }),
    }, 1);
    if (isRecord(body.error)) throw new MekoError(String(body.error.code ?? "rpc_error"), text(body.error.message));
    const content = isRecord(body.result) && Array.isArray(body.result.content) ? body.result.content[0] : undefined;
    const raw = isRecord(content) ? text(content.text) : "";
    let reply: unknown;
    try {
      reply = JSON.parse(raw);
    } catch {
      // A few legacy paths answer in plain text ("Error: metadata must be a valid JSON string.").
      throw new MekoError("unexpected_reply", `${name}: ${raw.slice(0, 200)}`);
    }
    if (!isRecord(reply)) throw new MekoError("unexpected_reply", `${name} did not return an object`);
    if (typeof reply.error === "string") throw new MekoError(reply.error, text(reply.detail));
    return reply;
  }

  private async rest(path: string): Promise<Record<string, unknown>> {
    const body = await this.send(this.restUrl, `/api/v1${path}`, { method: "GET", headers: {} });
    if (isRecord(body.error)) throw new MekoError(String(body.error.code ?? "rest_error"), text(body.error.message));
    if (!isRecord(body.data)) throw new MekoError("unexpected_reply", `${path.split("?")[0]} returned no data`);
    return body.data;
  }

  private async send(
    base: string,
    path: string,
    init: { method: string; headers: Record<string, string>; body?: string },
    rpcId?: number,
  ): Promise<Record<string, unknown>> {
    let response: Response;
    try {
      response = await this.fetch(base + path, {
        ...init,
        headers: { ...init.headers, authorization: `Bearer ${this.options.token}`, "user-agent": USER_AGENT },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch {
      // The cause is dropped on purpose: it can carry the request, and the request carries the token.
      throw new MekoError("unreachable", `${path.split("?")[0]} did not answer (is Meko running at ${withoutCredentials(base)}?)`);
    }
    let body: unknown;
    try {
      body = (response.headers.get("content-type") ?? "").includes("text/event-stream")
        ? await readReply(response, rpcId)
        : JSON.parse(await response.text());
    } catch (error) {
      if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
        throw new MekoError("timeout", `${path.split("?")[0]} did not finish its reply in ${TIMEOUT_MS / 1000} s`);
      }
      throw new MekoError(`http_${response.status}`, `${path.split("?")[0]} did not answer with JSON`);
    }
    if (body === undefined) throw new MekoError("no_reply", `${path.split("?")[0]} ended its event stream without a reply`);
    if (!isRecord(body)) throw new MekoError(`http_${response.status}`, `${path.split("?")[0]} did not answer with an object`);
    if (!response.ok && !isRecord(body.error)) throw new MekoError(`http_${response.status}`, `${path.split("?")[0]} failed`);
    return body;
  }
}
