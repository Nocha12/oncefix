// Before-and-after measurement: real `claude -p` sessions on examples/measure-sample, one fresh copy per run.
//   ONCEFIX_DATAPACK=<id from `node dist/measure.mjs seed`> node scripts/measure.mjs --out <dir> [--agent claude|codex] [--model haiku] [--reps 1] [--jobs 3]
// Conditions: none (no team guidance), rules-file (every lesson pasted into CLAUDE.md or AGENTS.md), oncefix (a short
// instruction section and the UserPromptSubmit recall hook). Writes <dir>/runs.jsonl and <dir>/report.md.
// Codex runs go through the wrapper named by CODEX_RUN (called as `<wrapper> --prompt-file <file> -- exec ...`) and need the user-level
// hook from examples/codex/oncefix-scoped-hook.sh with <root>/oncefix in its ONCEFIX_HOOK_DIRS: Codex reads hooks only
// from trusted layers, and a scratch copy is not a trusted project. Each copy goes to <root>/<condition>/, where <root> is
// ONCEFIX_MEASURE_ROOT or $TMPDIR/oncefix-measure, so only the oncefix copies are in the hook's scope.
// A Codex oncefix run whose hook did not answer (no line for its directory in ONCEFIX_HOOK_LOG) is marked hookFired: false.
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

const root = resolve(dirname(new URL(import.meta.url).pathname), "..");
const { values } = parseArgs({ options: { out: { type: "string" }, agent: { type: "string", default: "claude" }, model: { type: "string" }, reps: { type: "string", default: "1" }, jobs: { type: "string", default: "3" }, only: { type: "string" } } });
if (!values.out || !process.env.ONCEFIX_DATAPACK || !["claude", "codex"].includes(values.agent)) {
  console.error("usage: ONCEFIX_DATAPACK=<id> node scripts/measure.mjs --out <dir> [--agent claude|codex] [--model haiku] [--reps 1] [--jobs 3] [--only task,task]");
  process.exit(2);
}
const codex = values.agent === "codex";
const agentName = codex ? "codex" : "claude-code";
const instructionsFile = codex ? "AGENTS.md" : "CLAUDE.md";
const model = values.model ?? (codex ? "" : "haiku");
const measureRoot = resolve(process.env.ONCEFIX_MEASURE_ROOT ?? join(tmpdir(), "oncefix-measure"));
const hookLog = process.env.ONCEFIX_HOOK_LOG ?? join(process.env.HOME, ".codex/hooks/oncefix-scoped-hook.log");
const out = resolve(values.out);
mkdirSync(out, { recursive: true });
const lessonsPath = join(root, "examples/measure/lessons.json");
let tasks = JSON.parse(readFileSync(join(root, "examples/measure/tasks.json"), "utf8"));
if (values.only) tasks = tasks.filter((task) => values.only.split(",").includes(task.id));
const measure = (...args) => execFileSync("node", [join(root, "dist/measure.mjs"), ...args], { encoding: "utf8" });
const oncefix = join(root, "dist/oncefix.mjs");

const RULES = measure("rules", lessonsPath);
const ONCEFIX_SECTION = [
  "## Team lessons (oncefix)",
  "",
  '- Team lessons that apply to a task are added to your context under "Team lessons that may apply to this task (oncefix)". Follow them.',
  `- If they are missing, run \`${oncefix} recall --agent ${agentName} --task "<the task in one line>"\`.`,
  "",
].join("\n");

const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=measure", "-c", "user.email=measure@example.invalid", ...args], { cwd, encoding: "utf8" });

function prepare(condition) {
  mkdirSync(join(measureRoot, condition), { recursive: true });
  const dir = realpathSync(mkdtempSync(join(measureRoot, condition, "run-")));
  cpSync(join(root, "examples/measure-sample"), dir, { recursive: true });
  if (condition === "rules-file") writeFileSync(join(dir, instructionsFile), RULES);
  if (condition === "oncefix") writeFileSync(join(dir, instructionsFile), ONCEFIX_SECTION);
  if (condition === "oncefix" && !codex) {
    mkdirSync(join(dir, ".claude"));
    const hook = { hooks: { UserPromptSubmit: [{ hooks: [{ type: "command", command: `node ${oncefix} recall --agent claude-code --hook`, timeout: 20 }] }] } };
    writeFileSync(join(dir, ".claude/settings.json"), JSON.stringify(hook, null, 2));
  }
  git(dir, "init", "-q");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "sample");
  return dir;
}

/** What the condition put in front of the agent: the instruction file, plus what the hook added. */
function guidance(condition, dir, task) {
  if (condition === "none") return "";
  const file = readFileSync(join(dir, instructionsFile), "utf8");
  if (condition === "rules-file") return file;
  return file + execFileSync("node", [oncefix, "recall", "--agent", agentName, "--task", task.prompt], { encoding: "utf8", env: process.env });
}

function claude(dir, prompt) {
  return new Promise((done) => {
    const args = ["-p", prompt, "--output-format", "json", "--model", model, "--permission-mode", "acceptEdits", "--allowedTools", "Read,Edit,Write,Glob,Grep", "--setting-sources", "project"];
    const child = spawn("claude", args, { cwd: dir, env: process.env, stdio: ["ignore", "pipe", "ignore"] });
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    const timer = setTimeout(() => child.kill("SIGTERM"), 300_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      try {
        done({ code, reply: JSON.parse(stdout) });
      } catch {
        done({ code, reply: null });
      }
    });
  });
}

/** One `codex exec` through the CODEX_RUN wrapper; tokens come from its JSON events, the reply shape is made to look like Claude's. */
function codexExec(dir, prompt) {
  return new Promise((done) => {
    const promptFile = `${dir}.prompt.md`;
    writeFileSync(promptFile, prompt + "\n");
    const run = process.env.CODEX_RUN;
    if (!run) throw new Error("set CODEX_RUN to a wrapper that runs `codex` after `--prompt-file <file> --`");
    const args = ["--prompt-file", promptFile, "--", "exec", "-C", dir, "--sandbox", "workspace-write", "--skip-git-repo-check", "--json", ...(model ? ["-m", model] : [])];
    // stderr is not read, so it must not be a pipe that fills up and stalls the run.
    const child = spawn(run, args, { cwd: dir, env: process.env, stdio: ["ignore", "pipe", "ignore"] });
    let stdout = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    const timer = setTimeout(() => child.kill("SIGTERM"), 600_000);
    child.on("close", (code) => {
      clearTimeout(timer);
      const events = stdout.split("\n").flatMap((line) => {
        try {
          return [JSON.parse(line)];
        } catch {
          return [];
        }
      });
      const turns = events.filter((event) => event.type === "turn.completed");
      if (!turns.length) return done({ code, reply: null });
      // Codex's input_tokens already include the cached ones.
      const input = turns.reduce((sum, turn) => sum + (turn.usage?.input_tokens ?? 0), 0);
      // Codex reports no turn count like Claude's num_turns; the commands it ran are the closest measure of work.
      const commands = events.filter((event) => event.type === "item.completed" && event.item?.type === "command_execution").length;
      done({ code, reply: { usage: { input_tokens: input }, commands } });
    });
  });
}

/** The hook logs `<dir> recall exit 0, N bytes` for every prompt it answered in scope. */
function hookAnswered(dir) {
  // Past 1 MB the hook moves its log to .log.1, so read both.
  return [`${hookLog}.1`, hookLog]
    .filter((file) => existsSync(file))
    .flatMap((file) => readFileSync(file, "utf8").split("\n"))
    .some((line) => line.includes(` ${dir} recall exit 0, `) && !line.endsWith(" 0 bytes"));
}

const jobs = [];
for (let rep = 1; rep <= Number(values.reps); rep++) for (const task of tasks) for (const condition of ["none", "rules-file", "oncefix"]) jobs.push({ rep, task, condition });

const runs = [];
let next = 0;
async function worker() {
  while (next < jobs.length) {
    const { rep, task, condition } = jobs[next++];
    const dir = prepare(condition);
    const context = guidance(condition, dir, task);
    const { code, reply } = await (codex ? codexExec : claude)(dir, task.prompt);
    git(dir, "add", "-A");
    const diff = git(dir, "diff", "--cached", "HEAD");
    const usage = reply?.usage ?? {};
    const inputTokens = reply ? (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) : undefined;
    const hookFired = codex && condition === "oncefix" ? hookAnswered(dir) : undefined;
    const run = { condition, task: task.id, rep, diff, context, inputTokens, exit: code, turns: reply?.num_turns, commands: reply?.commands, hookFired, costUsd: reply?.total_cost_usd, dir };
    runs.push(run);
    writeFileSync(join(out, "runs.jsonl"), runs.map((r) => JSON.stringify(r)).join("\n") + "\n");
    console.log(`${condition} ${task.id} #${rep}: exit ${code}${hookFired === false ? ", HOOK DID NOT ANSWER" : ""}, ${diff.split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++")).length} added lines`);
  }
}
await Promise.all(Array.from({ length: Number(values.jobs) }, worker));
const report = measure("score", lessonsPath, join(out, "runs.jsonl"));
writeFileSync(join(out, "report.md"), `Agent: ${values.agent}, model: ${model || "Codex default"}, Meko: ${process.env.ONCEFIX_MEKO_URL ?? "local"}, repetitions: ${values.reps}, tasks: ${tasks.length}\n\n${report}`);
console.log(report);
