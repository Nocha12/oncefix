import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { describe, expect, it } from "vitest";
import { Ledger } from "../src/ledger";
import { MekoStore } from "../src/meko-store";
import { Reviewer } from "../src/review";

// Runs against a real local Meko (`meko start`), in a fresh datapack it leaves behind:
//   MEKO_LIVE=1 npm test
const baseUrl = process.env.MEKO_URL ?? "http://127.0.0.1:7777";
const tokenFile = `${homedir()}/.meko/client.token`;
const token = process.env.MEKO_TOKEN ?? (existsSync(tokenFile) ? readFileSync(tokenFile, "utf8").trim() : "");

const callTool = async (name: string, args: Record<string, unknown>) => {
  const response = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  });
  return JSON.parse((await response.json()).result.content[0].text);
};

const DIFF = `--- a/docs/setup.md
+++ b/docs/setup.md
@@ -1,2 +1,3 @@
 # Setup
+Run npm install first.
 Then start the server.
`;

describe.skipIf(!process.env.MEKO_LIVE)("oncefix on a real Meko datapack", () => {
  it("one agent's lesson is recalled by a second and blocks a third, with the trace stored on the review's turn", async () => {
    const boot = await callTool("conversation_create", { agent_id: "oncefix-test", session_id: "oncefix:live-test" });
    const { datapack_id: datapackId } = await callTool("datapack_create", { name: `oncefix-live-${Date.now()}`, conversation_id: boot.id });
    const store = new MekoStore({ baseUrl, token, datapackId });
    const ledger = new Ledger(store);

    const pnpm = await ledger.learn(
      { rule: "Install packages with pnpm, never npm", why: "npm rewrote the lockfile and CI broke", scope: ["docs/**/*.md"], forbid: ["\\bnpm install\\b"] },
      { agent: "claude-code" },
    );
    // More than one page of other lessons, so the review has to read past Meko's 20 newest.
    for (let i = 1; i <= 24; i++) await ledger.learn({ rule: `Filler rule ${i} about module ${i}`, scope: [`src/module-${i}/**`] }, { agent: "claude-code" });

    await expect.poll(async () => (await ledger.recall({ task: "install the packages the project needs", agent: "codex" })).map((hit) => hit.id), { timeout: 20_000, interval: 1_000 }).toContain(pnpm.id);

    const review = await new Reviewer(ledger, store).review({ diff: DIFF, agent: "cursor" });
    expect(review.verdict).toBe("block");
    expect(review.findings).toMatchObject([{ lessonId: pnpm.id, path: "docs/setup.md", line: 2, learnedFrom: "claude-code" }]);

    const trace = await callTool("conversation_get", { datapack_id: datapackId, agent_id: "cursor", conversation_id: review.conversationId, include_messages: true });
    expect(trace.messages).toHaveLength(1);
    expect(trace.messages[0].reasoning).toContain(`docs/setup.md:2 breaks ${pnpm.id} (learned from claude-code)`);
  }, 120_000);
});
