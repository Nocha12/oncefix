// Shows what the demo left in Meko: the lessons as memories, and one review turn with its decision trace.
// usage: node inside-meko.mjs <agent> <conversation id>   (same ONCEFIX_* environment as demo.sh)
// Prints only lesson text, agent ids and the review turn: Meko's replies also carry the account's name and email.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";

const [agent, conversation] = process.argv.slice(2);
if (!agent || !conversation) {
  console.error("usage: node inside-meko.mjs <agent> <conversation id>");
  process.exit(2);
}
const base = (process.env.ONCEFIX_MEKO_URL?.trim() || "http://127.0.0.1:7777").replace(/\/+$/, "").replace(/\/mcp$/, "");
let origin;
try {
  origin = new URL(base).origin; // no user:password in anything printed
} catch {
  console.error("inside-meko: ONCEFIX_MEKO_URL is not a URL");
  process.exit(2);
}
const tokenFile = process.env.ONCEFIX_MEKO_TOKEN_FILE?.trim() || `${homedir()}/.meko/client.token`;
const token = process.env.ONCEFIX_MEKO_TOKEN?.trim() || readFileSync(tokenFile, "utf8").trim();
const datapack_id = process.env.ONCEFIX_DATAPACK;

function fail(message) {
  console.error(`inside-meko: ${message}`);
  process.exit(3);
}

async function tool(name, args) {
  let response, body;
  try {
    response = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${token}`,
        "user-agent": "oncefix-demo",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: { datapack_id, ...args } } }),
      signal: AbortSignal.timeout(15000),
    });
    body = await response.text();
  } catch (error) {
    fail(`${name}: could not reach Meko at ${origin} (${error?.name ?? "error"})`);
  }
  if (!response.ok) fail(`${name}: Meko answered HTTP ${response.status}`);
  // A JSON reply, or an event stream whose reply to our id 1 carries a result or an error.
  const candidates = body.trimStart().startsWith("{") ? [body] : body.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5));
  let reply;
  for (const c of candidates) {
    try {
      const parsed = JSON.parse(c);
      if (parsed?.id === 1 && ("result" in parsed || "error" in parsed)) reply = parsed;
    } catch {
      // keepalives and notifications are not ours
    }
  }
  if (!reply) fail(`${name}: no reply in Meko's answer`);
  if (reply.error) fail(`${name}: Meko error ${typeof reply.error.code === "number" ? reply.error.code : "?"}`);
  let result;
  try {
    result = JSON.parse(reply.result?.content?.[0]?.text ?? "");
  } catch {
    fail(`${name}: unexpected reply shape`);
  }
  if (result?.error) fail(`${name}: ${typeof result.error === "string" ? result.error : "error"}`);
  return result;
}

const session = await tool("conversation_create", { agent_id: agent, session_id: `oncefix:${agent}` });
const memories = await tool("memory_get_all", { agent_id: agent, conversation_id: session.id });
const rows = Array.isArray(memories.memories) ? memories.memories : [];
const lessons = rows.filter((row) => String(row.data ?? "").startsWith("[lesson]"));
console.log(`Memory: newest ${rows.length} memories in the datapack, visible to every agent`);
for (const row of lessons) {
  const text = String(row.data);
  const title = text.split("\n")[0].replace(/^\[lesson\]\s*/, "");
  const from = /learned-from:\s*(\S+)/.exec(text)?.[1] ?? "?";
  console.log(`  - lesson "${title}"  (taught to ${from})`);
}
// Meko also writes memories of its own from conversation turns; oncefix skips them, and so does this listing.
if (rows.length > lessons.length) console.log(`  - and ${rows.length - lessons.length} note(s) Meko wrote itself from conversations (not lessons)`);

const got = await tool("conversation_get", { agent_id: agent, conversation_id: conversation, include_messages: true });
const turn = got.messages?.[0];
console.log(`\nConversation "${got.title}" (agent ${got.agent_id}), one turn per review`);
console.log(`  input:  ${turn?.input}`);
console.log(`  output: ${turn?.output}`);
console.log("  reasoning (decision trace):");
for (const l of String(turn?.reasoning ?? "").split("\n")) console.log(`    ${l}`);
console.log("  plan:");
for (const step of turn?.plan ?? []) console.log(`    - ${step}`);
const meta = turn?.metadata ?? {};
console.log("  metadata:");
console.log(`    verdict: ${meta.verdict}, agent: ${meta.agent}, lessons consulted: ${(meta.consulted ?? []).length}`);
for (const b of meta.blocked ?? []) console.log(`    blocked by "${b.rule}", learned_from: ${b.learned_from}, lines: ${b.lines}`);
