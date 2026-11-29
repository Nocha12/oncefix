// Records what Meko Cloud really answers (MCP over an event stream, REST on its own host), so the adapter's
// tests are pinned to Cloud's response shapes as well as the local Meko's. Uses an existing datapack and adds
// two memories, opens three conversations and runs two searches: well inside the Free tier.
// usage: MEKO_CLOUD_KEY_FILE=<file> node scripts/record-meko-cloud-fixtures.mjs <datapack id>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const key = readFileSync(process.env.MEKO_CLOUD_KEY_FILE, "utf8").trim();
if (key.length < 20) throw new Error("MEKO_CLOUD_KEY_FILE holds no key");
const [datapack_id] = process.argv.slice(2);
if (!datapack_id) throw new Error("usage: node scripts/record-meko-cloud-fixtures.mjs <datapack id>");
const MCP = "https://mcp.mekodata.ai/mcp";
const REST = "https://api.mekodata.ai/api/v1";
const out = new URL("../tests/fixtures/meko-cloud/", import.meta.url);
mkdirSync(out, { recursive: true });

// The fixtures go into a public repository: no key, no account id, no name or email.
const scrub = (text) =>
  text
    .split(key)
    .join("<key>")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "person@example.invalid")
    .replace(/(\\*"(?:user_name|datapack_owner_name)\\*":\s*\\*")[^"\\]*/g, "$1A Person")
    .replace(/(\\*"user_id\\*":\s*\\*")[0-9a-f-]{36}/g, "$100000000-0000-0000-0000-000000000000")
    .replace(/(\\*"langfuse_project_id\\*":\s*\\*")[^"\\]*/g, "$1scrubbed");
const save = (name, response, raw) => {
  writeFileSync(
    new URL(`${name}.json`, out),
    JSON.stringify({ status: response.status, contentType: response.headers.get("content-type"), raw: scrub(raw) }, null, 2) + "\n",
  );
};
const lastMessage = (raw) => JSON.parse(raw.split("\n").filter((line) => line.startsWith("data:")).at(-1).slice(5));
const tool = async (fixture, name, args) => {
  const response = await fetch(MCP, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${key}`, "user-agent": "oncefix/0.1" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { datapack_id, ...args } } }),
  });
  const raw = await response.text();
  if (fixture) save(fixture, response, raw);
  return JSON.parse(lastMessage(raw).result.content[0].text);
};
const rest = async (fixture, path, headers = { authorization: `Bearer ${key}`, "user-agent": "oncefix/0.1" }) => {
  const response = await fetch(REST + path, { headers });
  save(fixture, response, await response.text());
};

const claude = await tool("conversation_create.session", "conversation_create", { agent_id: "claude-code", session_id: "oncefix:claude-code" });
const codex = await tool("conversation_create.session.codex", "conversation_create", { agent_id: "codex", session_id: "oncefix:codex" });
const lesson = "[lesson] Install packages with pnpm, never npm\nwhy: npm rewrote the lockfile and CI broke\nscope: package.json, docs/**/*.md\nforbid: \\bnpm install\\b\nlearned-from: claude-code";
await tool("memory_add", "memory_add", { agent_id: "claude-code", conversation_id: claude.id, text: lesson });
await tool("memory_add.codex", "memory_add", { agent_id: "codex", conversation_id: codex.id, text: "[lesson] Store dates in UTC\nlearned-from: codex" });
await new Promise((resolve) => setTimeout(resolve, 3000));

await tool("context_search", "context_search", { agent_id: "codex", conversation_id: codex.id, query: "add a dependency to the project", limit: 5 });
await rest("memories.page1", `/memories?datapack_id=${datapack_id}&page=1&page_size=1`);
await rest("memories.unauthorized", `/memories?datapack_id=${datapack_id}&page=1&page_size=20`, { authorization: "Bearer wrong", "user-agent": "oncefix/0.1" });
const review = await tool("conversation_create.titled", "conversation_create", { agent_id: "codex", title: "Review of docs/setup.md" });
await tool("conversation_add_message", "conversation_add_message", { agent_id: "codex", conversation_id: review.id, input: "Review change", output: "block: 1 added line(s) break a team lesson", reasoning: "Lessons consulted:\n- none" });
await tool("conversation_add_message.agent_id_mismatch", "conversation_add_message", { agent_id: "cursor", conversation_id: review.id, input: "x", output: "y" });
console.log("recorded into", out.pathname, "datapack", datapack_id);
