// Records Meko Cloud's replies for the parts oncefix uses beyond memory: a review turn with metadata read back,
// the conversation list, an audit report stored as an artifact, and the Self-learning status.
// Opens two conversations and stores one small artifact: well inside the Free tier.
// usage: MEKO_CLOUD_KEY_FILE=<file> node scripts/record-meko-cloud-parts.mjs <datapack id>
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const key = readFileSync(process.env.MEKO_CLOUD_KEY_FILE, "utf8").trim();
if (key.length < 20) throw new Error("MEKO_CLOUD_KEY_FILE holds no key");
const [datapack_id] = process.argv.slice(2);
if (!datapack_id) throw new Error("usage: node scripts/record-meko-cloud-parts.mjs <datapack id>");
const MCP = "https://mcp.mekodata.ai/mcp";
const out = new URL("../tests/fixtures/meko-cloud/", import.meta.url);
mkdirSync(out, { recursive: true });

// The fixtures go into a public repository: no key, no account id, no name or email.
const scrub = (text) =>
  text
    .split(key)
    .join("<key>")
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "person@example.invalid")
    .replace(/(\\*"(?:user_name|datapack_owner_name|user_email_id)\\*":\s*\\*")[^"\\]*/g, "$1A Person")
    .replace(/(\\*"user_id\\*":\s*\\*")[0-9a-f-]{36}/g, "$100000000-0000-0000-0000-000000000000")
    .replace(/(\\*"datapack_name\\*":\s*\\*")[^"\\]*/g, "$1oncefix-fixtures")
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

const review = await tool(null, "conversation_create", { agent_id: "codex", title: "Review of docs/setup.md" });
const metadata = {
  oncefix: "review",
  verdict: "block",
  agent: "codex",
  consulted: ["7a7bfb1a-0296-4584-99f8-7ce6a34f9aef"],
  blocked: [{ lesson: "7a7bfb1a-0296-4584-99f8-7ce6a34f9aef", rule: "Install packages with pnpm, never npm", learned_from: "claude-code", lines: 1 }],
};
await tool("conversation_add_message.metadata", "conversation_add_message", {
  agent_id: "codex",
  conversation_id: review.id,
  input: "Review change by codex to: docs/setup.md",
  output: "block: 1 added line(s) break a team lesson",
  reasoning: "Lessons consulted:\n- 7a7bfb1a-0296-4584-99f8-7ce6a34f9aef",
  metadata: JSON.stringify(metadata),
  plan: ["Read every lesson that covers the changed files", "Check each added line against the lessons' patterns", "Block on a match and cite the lesson"],
});
await tool("artifact_put", "artifact_put", {
  agent_id: "codex",
  conversation_id: review.id,
  filename: "oncefix-review.md",
  content_type: "text/markdown",
  content_base64: Buffer.from("# oncefix review: block\n").toString("base64"),
});
await new Promise((resolve) => setTimeout(resolve, 6000));
await tool("conversation_get.messages", "conversation_get", { agent_id: "codex", conversation_id: review.id, include_messages: true });
await tool("conversation_list", "conversation_list", { agent_id: "oncefix", limit: 2 });
await tool("selflearning_status", "selflearning_status", { conversation_id: review.id, last: "30d" });
console.log("recorded into", out.pathname, "datapack", datapack_id);
