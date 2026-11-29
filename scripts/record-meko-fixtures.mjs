// Records what a local Meko really answers, so the adapter's tests are pinned to real response shapes.
// Needs `meko start`. Makes a datapack named oncefix-fixtures-<time> and leaves it in place.
// usage: node scripts/record-meko-fixtures.mjs
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";

const base = process.env.MEKO_URL ?? "http://127.0.0.1:7777";
const token = process.env.MEKO_TOKEN ?? readFileSync(`${homedir()}/.meko/client.token`, "utf8").trim();
const out = new URL("../tests/fixtures/meko/", import.meta.url);
mkdirSync(out, { recursive: true });

const save = (name, status, body) => {
  if (name) writeFileSync(new URL(`${name}.json`, out), JSON.stringify({ status, body: JSON.parse(body) }, null, 2) + "\n");
  return JSON.parse(body);
};
const tool = async (fixture, name, args) => {
  const response = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  const reply = save(fixture, response.status, await response.text());
  return JSON.parse(reply.result.content[0].text);
};
const rest = async (fixture, path, authorization = `Bearer ${token}`) => {
  const response = await fetch(`${base}/api/v1${path}`, { headers: { authorization } });
  return save(fixture, response.status, await response.text());
};

const boot = await tool(null, "conversation_create", { agent_id: "claude-code", session_id: "oncefix:claude-code" });
const pack = await tool("datapack_create", "datapack_create", { name: `oncefix-fixtures-${Date.now()}`, conversation_id: boot.id });
const datapack_id = pack.datapack_id;

const claude = await tool("conversation_create.session", "conversation_create", { datapack_id, agent_id: "claude-code", session_id: "oncefix:claude-code" });
const codex = await tool("conversation_create.session.codex", "conversation_create", { datapack_id, agent_id: "codex", session_id: "oncefix:codex" });
const lesson = "[lesson] Install packages with pnpm, never npm\nwhy: npm rewrote the lockfile and CI broke\nscope: package.json, docs/**/*.md\nforbid: \\bnpm install\\b\nlearned-from: claude-code";
await tool("memory_add", "memory_add", { datapack_id, agent_id: "claude-code", conversation_id: claude.id, text: lesson });
await tool("memory_add.codex", "memory_add", { datapack_id, agent_id: "codex", conversation_id: codex.id, text: "[lesson] Store dates in UTC\nlearned-from: codex" });
await new Promise((resolve) => setTimeout(resolve, 2000));

await tool("context_search", "context_search", { datapack_id, agent_id: "codex", conversation_id: codex.id, query: "add a dependency to the project", limit: 5 });
await tool("context_search.limit1", "context_search", { datapack_id, agent_id: "codex", conversation_id: codex.id, query: "add a dependency to the project", limit: 1 });
await rest("memories.page1", `/memories?datapack_id=${datapack_id}&page=1&page_size=1`);
await rest("memories.page2", `/memories?datapack_id=${datapack_id}&page=2&page_size=1`);
await rest("memories.unauthorized", `/memories?datapack_id=${datapack_id}`, "Bearer wrong");

const review = await tool("conversation_create.titled", "conversation_create", { datapack_id, agent_id: "codex", title: "Review of docs/setup.md" });
await tool("conversation_add_message", "conversation_add_message", { datapack_id, agent_id: "codex", conversation_id: review.id, input: "Review change", output: "block: 1 added line(s) break a team lesson", reasoning: "Lessons consulted:\n- none" });
await tool("conversation_get", "conversation_get", { datapack_id, agent_id: "codex", conversation_id: review.id, include_messages: true });
await tool("conversation_add_message.agent_id_mismatch", "conversation_add_message", { datapack_id, agent_id: "cursor", conversation_id: review.id, input: "x", output: "y" });
await tool("memory_add.conversation_id_required", "memory_add", { datapack_id, agent_id: "codex", conversation_id: "", text: "x" });
await tool("memory_add.datapack_access_denied", "memory_add", { datapack_id: "00000000-0000-0000-0000-000000000000", agent_id: "codex", conversation_id: codex.id, text: "x" });
console.log("recorded into", out.pathname, "datapack", datapack_id);
