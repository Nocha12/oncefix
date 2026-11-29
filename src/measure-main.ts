// The before-and-after measurement's helper, bundled to dist/measure.mjs. scripts/measure.mjs drives it.
//   measure rules <lessons.json>                 the rules file a team would paste into CLAUDE.md
//   measure seed <lessons.json>                  a fresh datapack on a local Meko holding every lesson; prints its id
//                                                (ONCEFIX_DATAPACK=<id>: fill that one instead, as on Meko Cloud, where a
//                                                datapack is made in the console or with POST /api/v1/datapacks)
//   measure score <lessons.json> <runs.jsonl>    the report, then every repeat found
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { Ledger, type NewLesson } from "./ledger";
import { formatReport, rulesFile, scoreRuns, type Run } from "./measure";
import { MekoStore } from "./meko-store";

const [command, lessonsPath = "", runsPath = ""] = process.argv.slice(2);
const lessons = (JSON.parse(readFileSync(lessonsPath, "utf8")) as NewLesson[]).map((lesson) => ({ scope: [], forbid: [], why: "", ...lesson }));

if (command === "rules") {
  process.stdout.write(rulesFile(lessons));
} else if (command === "seed") {
  const baseUrl = (process.env.ONCEFIX_MEKO_URL ?? "http://127.0.0.1:7777").replace(/\/+$/, "").replace(/\/mcp$/, "");
  const tokenFile = process.env.ONCEFIX_MEKO_TOKEN_FILE ?? `${homedir()}/.meko/client.token`;
  const token = process.env.ONCEFIX_MEKO_TOKEN ?? readFileSync(tokenFile, "utf8").trim();
  let datapackId = process.env.ONCEFIX_DATAPACK ?? "";
  if (!datapackId && new URL(baseUrl).hostname.endsWith("mekodata.ai")) {
    // Creating one here speaks plain JSON-RPC, which Meko Cloud answers as an event stream.
    console.error("on Meko Cloud, create the datapack in the console and set ONCEFIX_DATAPACK");
    process.exit(2);
  }
  if (!datapackId) {
    const callTool = async (name: string, args: Record<string, unknown>) => {
      const response = await fetch(`${baseUrl}/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
      });
      const reply = JSON.parse((await response.json()).result.content[0].text);
      if (reply.error) throw new Error(`${name}: ${reply.error}`);
      return reply;
    };
    const boot = await callTool("conversation_create", { agent_id: "oncefix-measure", session_id: "oncefix:measure" });
    ({ datapack_id: datapackId } = await callTool("datapack_create", { name: `oncefix-measure-${Date.now()}`, conversation_id: boot.id }));
  }
  const ledger = new Ledger(new MekoStore({ baseUrl, token, datapackId }));
  for (const lesson of lessons) await ledger.learn(lesson, { agent: "team" });
  process.stdout.write(`${datapackId}\n`);
} else if (command === "score") {
  const runs = readFileSync(runsPath, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Run);
  const order = ["none", "rules-file", "oncefix"];
  runs.sort((a, b) => order.indexOf(a.condition) - order.indexOf(b.condition));
  const scores = await scoreRuns(runs, lessons);
  const lines = [formatReport(scores, { rulesFile: "rules-file" }), "", "Repeats found:"];
  for (const score of scores) for (const r of score.repeats) lines.push(`- ${score.condition} / ${r.task}: ${r.path}:${r.line} "${r.text.trim()}" breaks "${r.rule}"`);
  if (scores.every((score) => score.repeats.length === 0)) lines.push("- none");
  lines.push("", "Input tokens the agent reported (all turns, cache included):");
  for (const score of scores) lines.push(`- ${score.condition}: ${score.inputTokens ?? "not reported"}`);
  process.stdout.write(lines.join("\n") + "\n");
} else {
  process.stderr.write("usage: measure rules|seed|score <lessons.json> [runs.jsonl]\n");
  process.exit(2);
}
