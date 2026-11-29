import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { MekoError, MekoStore } from "../src/meko-store";

// Replies recorded from Meko Cloud on 2026-11-24 by scripts/record-meko-cloud-fixtures.mjs, byte for byte.
const recorded = (name: string): { status: number; contentType: string; raw: string } =>
  JSON.parse(readFileSync(new URL(`./fixtures/meko-cloud/${name}.json`, import.meta.url), "utf8"));

interface Call {
  url: string;
  headers: Headers;
  tool?: string;
}

/** Meko Cloud: MCP answers as an event stream, REST lives on another host. Unknown hosts get no answer. */
const fakeCloud = (replies: Record<string, string>) => {
  const calls: Call[] = [];
  const fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    let key: string;
    if (url.origin === "https://mcp.mekodata.ai" && url.pathname === "/mcp") {
      const { params } = JSON.parse(String(init?.body));
      calls.push({ url: String(url), headers, tool: params.name });
      key = params.name;
    } else if (url.origin === "https://api.mekodata.ai") {
      calls.push({ url: String(url), headers });
      key = url.pathname + url.search;
    } else {
      throw new TypeError(`fetch failed: nothing at ${url.origin}`);
    }
    const name = replies[key];
    if (!name) throw new Error(`fakeCloud has no reply for ${key}`);
    const { status, contentType, raw } = recorded(name);
    return new Response(raw, { status, headers: { "content-type": contentType } });
  };
  return { calls, fetch: fetch as typeof globalThis.fetch };
};

const DATAPACK = "11111111-1111-1111-1111-111111111111";
const cloudStore = (replies: Record<string, string>) => {
  const cloud = fakeCloud(replies);
  const store = new MekoStore({ baseUrl: "https://mcp.mekodata.ai", token: "cloud-key", datapackId: DATAPACK, fetch: cloud.fetch });
  return { store, calls: cloud.calls };
};

const PNPM_LESSON =
  "[lesson] Install packages with pnpm, never npm\nwhy: npm rewrote the lockfile and CI broke\nscope: package.json, docs/**/*.md\nforbid: \\bnpm install\\b\nlearned-from: claude-code";

describe("MekoStore on Meko Cloud", () => {
  it("reads a tool's reply from Meko Cloud's event stream", async () => {
    const { store } = cloudStore({ conversation_create: "conversation_create.session.codex", context_search: "context_search" });

    const found = await store.memorySearch({ query: "add a dependency to the project", agentId: "codex", limit: 5 });

    expect(found).toContainEqual({ id: "ac91df66-8c6d-4d5b-8e37-fed5dc3b181c", text: PNPM_LESSON });
  });

  it("lists memories through Meko Cloud's REST host, api.mekodata.ai, not the MCP host", async () => {
    const { store, calls } = cloudStore({ [`/api/v1/memories?datapack_id=${DATAPACK}&page=1&page_size=1`]: "memories.page1" });

    const page = await store.memoryGetAll({ agentId: "cursor", page: 1, pageSize: 1 });

    expect(page).toEqual({ memories: [{ id: "69721639-0a15-48bd-9e28-53ff2e4ce911", text: "[lesson] Store dates in UTC\nlearned-from: codex" }], totalPages: 2 });
    expect(calls[0]!.headers.get("authorization")).toBe("Bearer cloud-key");
  });

  it("accepts Meko Cloud's MCP URL as its docs print it, with /mcp at the end", async () => {
    const cloud = fakeCloud({
      conversation_create: "conversation_create.session.codex",
      context_search: "context_search",
      [`/api/v1/memories?datapack_id=${DATAPACK}&page=1&page_size=1`]: "memories.page1",
    });
    const store = new MekoStore({ baseUrl: "https://mcp.mekodata.ai/mcp", token: "cloud-key", datapackId: DATAPACK, fetch: cloud.fetch });

    await store.memorySearch({ query: "add a dependency to the project", agentId: "codex", limit: 5 });
    const page = await store.memoryGetAll({ agentId: "codex", page: 1, pageSize: 1 });

    expect(page.totalPages).toBe(2);
  });

  it("skips an event that is not JSON, such as a keepalive, and still finds the reply", async () => {
    const { status, raw } = recorded("memory_add");
    const cloud = fakeCloud({ conversation_create: "conversation_create.session" });
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (JSON.parse(String(init?.body)).params.name !== "memory_add") return cloud.fetch(input, init);
      return new Response("data: [ping]\n\n" + raw, { status, headers: { "content-type": "text/event-stream" } });
    };
    const store = new MekoStore({ baseUrl: "https://mcp.mekodata.ai", token: "cloud-key", datapackId: DATAPACK, fetch });

    expect((await store.memoryAdd({ text: PNPM_LESSON, agentId: "claude-code" })).id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("takes the reply as soon as it arrives, even if Cloud leaves the stream open", async () => {
    const { status, raw } = recorded("memory_add");
    const cloud = fakeCloud({ conversation_create: "conversation_create.session" });
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (JSON.parse(String(init?.body)).params.name !== "memory_add") return cloud.fetch(input, init);
      const body = new ReadableStream({ start: (stream) => stream.enqueue(new TextEncoder().encode(raw)) });
      return new Response(body, { status, headers: { "content-type": "text/event-stream" } });
    };
    const store = new MekoStore({ baseUrl: "https://mcp.mekodata.ai", token: "cloud-key", datapackId: DATAPACK, fetch });

    const added = await Promise.race([
      store.memoryAdd({ text: PNPM_LESSON, agentId: "claude-code" }),
      new Promise((done) => setTimeout(() => done("still waiting"), 1_000)),
    ]);

    expect(added).toMatchObject({ id: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  });

  it("ignores a message answering another request id", async () => {
    const { status, raw } = recorded("memory_add");
    const cloud = fakeCloud({ conversation_create: "conversation_create.session" });
    const other = `data: ${JSON.stringify({ jsonrpc: "2.0", id: 99, error: { code: -1, message: "not yours" } })}\n\n`;
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (JSON.parse(String(init?.body)).params.name !== "memory_add") return cloud.fetch(input, init);
      return new Response(raw + other, { status, headers: { "content-type": "text/event-stream" } });
    };
    const store = new MekoStore({ baseUrl: "https://mcp.mekodata.ai", token: "cloud-key", datapackId: DATAPACK, fetch });

    expect((await store.memoryAdd({ text: PNPM_LESSON, agentId: "claude-code" })).id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("says the stream held no reply when it is empty, not that the answer was not JSON", async () => {
    const fetch = (async () => new Response("", { status: 200, headers: { "content-type": "text/event-stream" } })) as typeof globalThis.fetch;
    const store = new MekoStore({ baseUrl: "https://mcp.mekodata.ai", token: "cloud-key", datapackId: DATAPACK, fetch });

    await expect(store.memoryAdd({ text: PNPM_LESSON, agentId: "claude-code" })).rejects.toMatchObject({ code: "no_reply" });
  });

  it("names itself in a User-Agent on every call, as Meko Cloud's REST docs ask", async () => {
    const { store, calls } = cloudStore({
      conversation_create: "conversation_create.session.codex",
      context_search: "context_search",
      [`/api/v1/memories?datapack_id=${DATAPACK}&page=1&page_size=1`]: "memories.page1",
    });

    await store.memorySearch({ query: "add a dependency to the project", agentId: "codex", limit: 5 });
    await store.memoryGetAll({ agentId: "codex", page: 1, pageSize: 1 });

    expect(calls).toHaveLength(3);
    for (const call of calls) expect(call.headers.get("user-agent")).toMatch(/^oncefix\/\d/);
  });

  it("fails with Meko's code when a tool's in-band error arrives in the event stream", async () => {
    const { store } = cloudStore({ conversation_add_message: "conversation_add_message.agent_id_mismatch" });

    const failed = store.conversationAddMessage({ conversationId: "b1414c2cbf27483c948342e2a2bcecad", agentId: "cursor", input: "x", output: "y", reasoning: "" });

    await expect(failed).rejects.toBeInstanceOf(MekoError);
    await expect(failed).rejects.toMatchObject({ code: "agent_id_mismatch" });
  });

  it("fails with the REST error code when Meko Cloud refuses the key, without naming it", async () => {
    const { store } = cloudStore({ [`/api/v1/memories?datapack_id=${DATAPACK}&page=1&page_size=20`]: "memories.unauthorized" });

    const failed = store.memoryGetAll({ agentId: "cursor", page: 1, pageSize: 20 });

    await expect(failed).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(failed).rejects.not.toThrow(/cloud-key/);
  });

  it("skips notifications that come before the reply in the event stream", async () => {
    const { status, raw } = recorded("memory_add");
    const notice = 'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/message","params":{"level":"info","data":"saving"}}\n\n';
    const cloud = fakeCloud({ conversation_create: "conversation_create.session" });
    const fetch: typeof globalThis.fetch = async (input, init) => {
      if (JSON.parse(String(init?.body)).params.name !== "memory_add") return cloud.fetch(input, init);
      return new Response(notice + raw.replace(/\r?\n/g, "\r\n"), { status, headers: { "content-type": "text/event-stream" } });
    };
    const store = new MekoStore({ baseUrl: "https://mcp.mekodata.ai/", token: "cloud-key", datapackId: DATAPACK, fetch });

    const saved = await store.memoryAdd({ text: PNPM_LESSON, agentId: "claude-code" });

    expect(saved.id).toMatch(/^[0-9a-f-]{36}$/);
  });
});
