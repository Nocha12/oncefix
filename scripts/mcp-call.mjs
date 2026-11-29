// Calls one tool on the local Meko MCP endpoint and prints the raw JSON-RPC reply.
// usage: node scripts/mcp-call.mjs <method> [json-params]   (method: tools/list, or a tool name)
import { readFileSync } from "node:fs";
import { homedir } from "node:os";

const url = process.env.MEKO_MCP_URL ?? "http://127.0.0.1:7777/mcp";
const token = process.env.MEKO_TOKEN ?? readFileSync(`${homedir()}/.meko/client.token`, "utf8").trim();
const [method, params = "{}"] = process.argv.slice(2);
const body = method.includes("/")
  ? { jsonrpc: "2.0", id: 1, method, params: JSON.parse(params) }
  : { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: method, arguments: JSON.parse(params) } };
const response = await fetch(url, {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
  body: JSON.stringify(body),
});
console.log(response.status, await response.text());
