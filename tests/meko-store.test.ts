import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MekoError, MekoStore } from "../src/meko-store";

// Replies recorded from a local Meko 1.20261123.0 by scripts/record-meko-fixtures.mjs.
const recorded = (name: string): { status: number; body: unknown } =>
  JSON.parse(readFileSync(new URL(`./fixtures/meko/${name}.json`, import.meta.url), "utf8"));

interface Call {
  url: string;
  authorization: string | null;
  tool?: string;
  args?: Record<string, unknown>;
}

/** A Meko that answers each tool or REST path with a recorded reply, and remembers what it was asked. */
const fakeMeko = (replies: Record<string, string>) => {
  const calls: Call[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const authorization = new Headers(init?.headers).get("authorization");
    let key: string;
    if (url.endsWith("/mcp")) {
      const { params } = JSON.parse(String(init?.body));
      calls.push({ url, authorization, tool: params.name, args: params.arguments });
      key = params.name;
    } else {
      calls.push({ url, authorization });
      key = new URL(url).pathname + new URL(url).search;
    }
    const name = replies[key];
    if (!name) throw new Error(`fakeMeko has no reply for ${key}`);
    const { status, body } = recorded(name);
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  return { calls, fetch: fetch as typeof globalThis.fetch };
};

const DATAPACK = "c47b375a-8465-4fba-b143-f55f637c4203";
const storeOver = (replies: Record<string, string>) => {
  const meko = fakeMeko(replies);
  const store = new MekoStore({ baseUrl: "http://127.0.0.1:7777", token: "local-token", datapackId: DATAPACK, fetch: meko.fetch });
  return { store, calls: meko.calls };
};

const PNPM_LESSON =
  "[lesson] Install packages with pnpm, never npm\nwhy: npm rewrote the lockfile and CI broke\nscope: package.json, docs/**/*.md\nforbid: \\bnpm install\\b\nlearned-from: claude-code";

describe("MekoStore", () => {
  it("saves a memory word for word in the agent's own session conversation and returns Meko's id", async () => {
    const { store, calls } = storeOver({ conversation_create: "conversation_create.session", memory_add: "memory_add" });

    const saved = await store.memoryAdd({ text: PNPM_LESSON, agentId: "claude-code" });

    expect(saved).toEqual({ id: "7a7bfb1a-0296-4584-99f8-7ce6a34f9aef" });
    expect(calls.map((call) => call.tool)).toEqual(["conversation_create", "memory_add"]);
    expect(calls[0]!.args).toEqual({ datapack_id: DATAPACK, agent_id: "claude-code", session_id: "oncefix:claude-code" });
    expect(calls[1]!.args).toEqual({
      datapack_id: DATAPACK,
      agent_id: "claude-code",
      conversation_id: "3e52c120845039292eca141bf4147ed4",
      text: PNPM_LESSON,
    });
    expect(calls[1]!.authorization).toBe("Bearer local-token");
  });

  it("opens an agent's session conversation once, however many calls the agent makes", async () => {
    const { store, calls } = storeOver({ conversation_create: "conversation_create.session", memory_add: "memory_add" });

    await Promise.all([
      store.memoryAdd({ text: PNPM_LESSON, agentId: "claude-code" }),
      store.memoryAdd({ text: PNPM_LESSON, agentId: "claude-code" }),
    ]);

    expect(calls.filter((call) => call.tool === "conversation_create")).toHaveLength(1);
  });

  it("searches with context_search and returns a lesson another agent saved", async () => {
    const { store, calls } = storeOver({ conversation_create: "conversation_create.session.codex", context_search: "context_search" });

    const found = await store.memorySearch({ query: "add a dependency to the project", agentId: "codex", limit: 5 });

    expect(found).toEqual([{ id: "7a7bfb1a-0296-4584-99f8-7ce6a34f9aef", text: PNPM_LESSON }]);
    expect(calls[1]).toMatchObject({
      tool: "context_search",
      args: { datapack_id: DATAPACK, agent_id: "codex", query: "add a dependency to the project", limit: 5 },
    });
  });

  it("lists every memory page by page through the REST API, since memory_get_all stops at the 20 newest", async () => {
    const { store, calls } = storeOver({
      [`/api/v1/memories?datapack_id=${DATAPACK}&page=1&page_size=1`]: "memories.page1",
      [`/api/v1/memories?datapack_id=${DATAPACK}&page=2&page_size=1`]: "memories.page2",
    });

    const first = await store.memoryGetAll({ agentId: "cursor", page: 1, pageSize: 1 });
    const second = await store.memoryGetAll({ agentId: "cursor", page: 2, pageSize: 1 });

    expect(first).toEqual({ memories: [{ id: expect.any(String), text: "[lesson] Store dates in UTC\nlearned-from: codex" }], totalPages: 2 });
    expect(second.memories).toEqual([{ id: "7a7bfb1a-0296-4584-99f8-7ce6a34f9aef", text: PNPM_LESSON }]);
    expect(calls[0]!.authorization).toBe("Bearer local-token");
  });

  it("records a review as a new titled conversation with the reasoning on its turn", async () => {
    const { store, calls } = storeOver({ conversation_create: "conversation_create.titled", conversation_add_message: "conversation_add_message" });

    const { id } = await store.conversationCreate({ agentId: "codex", title: "Review of docs/setup.md" });
    await store.conversationAddMessage({ conversationId: id, agentId: "codex", input: "Review change", output: "block", reasoning: "Lessons consulted:\n- none" });

    expect(id).toBe("63dcea6dd58da3c3f675ee0f7ff87ee7");
    expect(calls[0]!.args).toEqual({ datapack_id: DATAPACK, agent_id: "codex", title: "Review of docs/setup.md" });
    expect(calls[1]!.args).toEqual({
      datapack_id: DATAPACK,
      agent_id: "codex",
      conversation_id: id,
      input: "Review change",
      output: "block",
      reasoning: "Lessons consulted:\n- none",
    });
  });

  it("fails loudly with Meko's code when a tool answers with an in-band error", async () => {
    const { store } = storeOver({ conversation_add_message: "conversation_add_message.agent_id_mismatch" });

    const failed = store.conversationAddMessage({ conversationId: "63dcea6dd58da3c3f675ee0f7ff87ee7", agentId: "cursor", input: "x", output: "y", reasoning: "" });

    await expect(failed).rejects.toBeInstanceOf(MekoError);
    await expect(failed).rejects.toMatchObject({ code: "agent_id_mismatch" });
  });

  it("fails with the REST error code when the token is wrong", async () => {
    const { store } = storeOver({ [`/api/v1/memories?datapack_id=${DATAPACK}&page=1&page_size=20`]: "memories.unauthorized" });

    const failed = store.memoryGetAll({ agentId: "cursor", page: 1, pageSize: 20 });

    await expect(failed).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("fails instead of reporting no lessons when Meko's memory search did not run", async () => {
    const meko = fakeMeko({ conversation_create: "conversation_create.session.codex" });
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (JSON.parse(String(init?.body)).params.name !== "context_search") return meko.fetch(input, init);
      const reply = JSON.stringify({ results: { knowledge_base: null, memory: null, conversation: null } });
      return Response.json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: reply }] } });
    };
    const store = new MekoStore({ baseUrl: "http://127.0.0.1:7777", token: "local-token", datapackId: DATAPACK, fetch });

    await expect(store.memorySearch({ query: "anything", agentId: "codex", limit: 5 })).rejects.toMatchObject({ code: "memory_search_unavailable" });
  });

  it("reports a Meko that cannot be reached as a MekoError that names no token", async () => {
    const fetch: typeof globalThis.fetch = async () => {
      throw new TypeError("fetch failed: Bearer local-token");
    };
    const store = new MekoStore({ baseUrl: "http://127.0.0.1:7777", token: "local-token", datapackId: DATAPACK, fetch });

    const failed = store.memoryGetAll({ agentId: "cursor", page: 1, pageSize: 20 });

    await expect(failed).rejects.toMatchObject({ name: "MekoError", code: "unreachable" });
    await expect(failed).rejects.not.toThrow(/local-token/);
  });
});
