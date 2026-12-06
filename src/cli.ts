import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { captureLesson, type Correction } from "./capture";
import type { ContextStore } from "./context-store";
import { initAgentConfig, isInitAgent, SUPPORTED_INIT_AGENTS } from "./init";
import { Ledger, type LessonHit } from "./ledger";
import { formatLesson } from "./lesson";
import { MekoError, MekoStore } from "./meko-store";
import { readDiff } from "./diff";
import { teamReport } from "./report";
import { Reviewer } from "./review";

export interface CliIo {
  stdin: string;
  env: Record<string, string | undefined>;
  /** Working directory used by `oncefix init` when `--dir` is omitted. */
  cwd?: string;
  /** The store to use. Without one, the Meko datapack named in the environment. */
  store?: ContextStore;
  /** For the Meko store; the global fetch by default. */
  fetch?: typeof globalThis.fetch;
  /** How long `recall --hook` may take in all. Codex and Claude Code kill a hook at its timeout (20 s in our examples). */
  hookDeadlineMs?: number;
}

const HOOK_DEADLINE_MS = 12_000;

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

const describeHit = ({ id, lesson }: LessonHit) => {
  const details = [
    lesson.why && `why: ${lesson.why}`,
    lesson.scope.length && `files: ${lesson.scope.join(", ")}`,
    lesson.learnedFrom && `learned from ${lesson.learnedFrom}`,
  ].filter(Boolean);
  return `- ${lesson.rule}${details.length ? ` (${details.join("; ")})` : ""} [${id}]`;
};

class UsageError extends Error {}

const USAGE = `usage:
  oncefix init   --agent <cursor|claude-code|codex> [--dir <path>] [--force]
                 generate project hook/rule templates for an agent (no Meko connection required)
  oncefix recall --agent <name> [--task <text>] [--hook]
                 lessons for a task (or the task on stdin, plain or a hook's JSON); --hook answers as a prompt hook
  oncefix learn  --agent <name> [--dry-run] [--rule <text> --path <file> --before <line> --after <line> [--why <text>] [--scope <glob>]... [--forbid <regex>]...]
                 save the lesson a correction teaches (flags take precedence over stdin; or pipe JSON on stdin)
  oncefix review --agent <name>                   check a diff on stdin; exit 1 when it repeats a lesson
  oncefix report --agent <name> [--limit <n>]     which lessons stopped which agents, from the review traces
  oncefix gaps   --agent <name>                   searches Meko's Self-learning says found little: lessons to write
exit codes: 0 ok or pass, 1 blocked or nothing saved, 2 usage or setup, 3 Meko failed, 4 oncefix failed
environment: ONCEFIX_DATAPACK, ONCEFIX_AGENT, ONCEFIX_MEKO_URL (https://mcp.mekodata.ai for Meko Cloud), ONCEFIX_MEKO_REST_URL,
             ONCEFIX_MEKO_TOKEN or ONCEFIX_MEKO_TOKEN_FILE`;

/** A hook hands over JSON (Claude Code sends `{prompt, ...}` to UserPromptSubmit); a person or script, plain text. */
const taskFrom = (stdin: string, hook: boolean) => {
  try {
    const parsed: unknown = JSON.parse(stdin);
    // Hook JSON without a prompt is another event's payload; its paths and ids are no task to search on.
    if (typeof parsed === "object" && parsed !== null) {
      const prompt = (parsed as { prompt?: unknown }).prompt;
      return typeof prompt === "string" ? prompt : "";
    }
  } catch {
    // Not JSON: the text is the task. A hook always sends JSON, so its input was cut short (see main.ts); its
    // paths and ids are no task to search on.
    if (hook) return "";
  }
  return stdin;
};

const isStringList = (value: unknown) => Array.isArray(value) && value.every((item) => typeof item === "string");

const CORRECTION_KEYS = ["rule", "why", "path", "before", "after", "scope", "forbid"];

function correctionFrom(stdin: string): Correction {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdin);
  } catch {
    throw new UsageError("learn reads a correction as flags (--rule --path --before --after) or JSON on stdin: {rule, why?, path, before, after, scope?, forbid?}");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new UsageError("the correction must be a JSON object");
  const input = parsed as Record<string, unknown>;
  const unknown = Object.keys(input).filter((key) => !CORRECTION_KEYS.includes(key));
  if (unknown.length) throw new UsageError(`the correction has keys oncefix does not know: ${unknown.join(", ")} (use ${CORRECTION_KEYS.join(", ")})`);
  const missing = ["rule", "path", "before", "after"].filter((key) => typeof input[key] !== "string" || !(input[key] as string).trim());
  if (missing.length) throw new UsageError(`the correction needs ${missing.join(", ")} as text`);
  if (input.why !== undefined && typeof input.why !== "string") throw new UsageError("why must be text");
  for (const key of ["scope", "forbid"]) {
    if (input[key] !== undefined && !isStringList(input[key])) throw new UsageError(`${key} must be a list of text`);
  }
  return input as unknown as Correction;
}

interface LearnFlagValues {
  rule?: string;
  why?: string;
  path?: string;
  before?: string;
  after?: string;
  scope?: string[];
  forbid?: string[];
}

const hasLearnFlags = (v: LearnFlagValues) =>
  v.rule !== undefined ||
  v.why !== undefined ||
  v.path !== undefined ||
  v.before !== undefined ||
  v.after !== undefined ||
  (v.scope !== undefined && v.scope.length > 0) ||
  (v.forbid !== undefined && v.forbid.length > 0);

function correctionFromFlags(v: LearnFlagValues): Correction {
  const missing = (["rule", "path", "before", "after"] as const).filter((key) => typeof v[key] !== "string" || !v[key]!.trim());
  if (missing.length) throw new UsageError(`the correction needs ${missing.map((k) => `--${k}`).join(", ")} as text`);
  if (v.why !== undefined && !v.why.trim()) throw new UsageError("--why must be non-empty text");
  if (v.scope?.some((item) => !item.trim())) throw new UsageError("--scope values must be non-empty text");
  if (v.forbid?.some((item) => !item.trim())) throw new UsageError("--forbid values must be non-empty text");
  const correction: Correction = {
    rule: v.rule!,
    path: v.path!,
    before: v.before!,
    after: v.after!,
  };
  if (v.why !== undefined) correction.why = v.why.trim();
  if (v.scope?.length) correction.scope = v.scope;
  if (v.forbid?.length) correction.forbid = v.forbid;
  return correction;
}

/** ONCEFIX_DATAPACK, ONCEFIX_MEKO_URL (a local Meko by default) and the token from ONCEFIX_MEKO_TOKEN or a file (Meko's client token by default). */
function mekoFrom(env: CliIo["env"], fetch?: typeof globalThis.fetch): MekoStore {
  const datapackId = env.ONCEFIX_DATAPACK?.trim();
  if (!datapackId) throw new UsageError("name the Meko datapack that holds the team's lessons in ONCEFIX_DATAPACK");
  let token = env.ONCEFIX_MEKO_TOKEN?.trim();
  if (!token) {
    const file = env.ONCEFIX_MEKO_TOKEN_FILE?.trim() || join(homedir(), ".meko", "client.token");
    try {
      token = readFileSync(file, "utf8").trim();
    } catch {
      throw new UsageError(`no Meko token: set ONCEFIX_MEKO_TOKEN or ONCEFIX_MEKO_TOKEN_FILE (could not read ${file})`);
    }
  }
  const restUrl = env.ONCEFIX_MEKO_REST_URL?.trim() || undefined;
  return new MekoStore({ baseUrl: env.ONCEFIX_MEKO_URL?.trim() || "http://127.0.0.1:7777", restUrl, token, datapackId, fetch });
}

export async function runCli(argv: string[], io: CliIo): Promise<CliResult> {
  const hook = argv[0] === "recall" && argv.includes("--hook");
  // Exit 4 is a fault in oncefix itself: the commit hook must not take it for a Meko outage (3) and let the commit through.
  let result = runOrExplain(argv, io, hook).catch((error: unknown) => ({
    code: 4,
    stdout: "",
    stderr: `oncefix: internal error, ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}\n`,
  }));
  if (hook) {
    // One deadline for every call recall makes, so the agent never has to kill the hook.
    const ms = io.hookDeadlineMs ?? HOOK_DEADLINE_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<CliResult>((done) => {
      timer = setTimeout(() => done({ code: 3, stdout: "", stderr: `oncefix: no answer within ${ms / 1000} s\n` }), ms);
    });
    result = Promise.race([result, late]).finally(() => clearTimeout(timer));
  }
  const settled = await result;
  // A prompt hook that exits 2 blocks the person's prompt, and any other failure only adds noise: work without lessons instead.
  if (hook && settled.code !== 0) {
    return { code: 0, stdout: "", stderr: `oncefix: lessons not recalled: ${settled.stderr.replace(/^oncefix: /, "")}` };
  }
  return settled;
}

async function runOrExplain(argv: string[], io: CliIo, hook: boolean): Promise<CliResult> {
  try {
    return await run(argv, io);
  } catch (error) {
    // A hook's stderr ends up in a log, and Meko's detail can quote the prompt: only the code there.
    if (error instanceof MekoError) return { code: 3, stdout: "", stderr: `oncefix: ${hook ? `Meko ${error.code}` : error.message}\n` };
    if (error instanceof UsageError || (error as { code?: string }).code?.startsWith("ERR_PARSE_ARGS")) {
      return { code: 2, stdout: "", stderr: `oncefix: ${(error as Error).message}\n` };
    }
    throw error;
  }
}

async function run(argv: string[], io: CliIo): Promise<CliResult> {
  const [command, ...rest] = argv;
  if (!["init", "recall", "learn", "review", "report", "gaps"].includes(command ?? "")) throw new UsageError(USAGE);
  const { values } = parseArgs({
    args: rest,
    options: {
      agent: { type: "string" },
      task: { type: "string" },
      "dry-run": { type: "boolean" },
      hook: { type: "boolean" },
      limit: { type: "string" },
      rule: { type: "string" },
      why: { type: "string" },
      path: { type: "string" },
      before: { type: "string" },
      after: { type: "string" },
      scope: { type: "string", multiple: true },
      forbid: { type: "string", multiple: true },
      dir: { type: "string" },
      force: { type: "boolean" },
    },
  });
  if (values.hook && command !== "recall") throw new UsageError("--hook is for recall only");
  if (values.task !== undefined && command !== "recall") throw new UsageError("--task is for recall only");
  if (values["dry-run"] && command !== "learn") throw new UsageError("--dry-run is for learn only");
  if (values.limit !== undefined && command !== "report") throw new UsageError("--limit is for report only");
  if ((values.dir !== undefined || values.force) && command !== "init") {
    throw new UsageError("--dir and --force are for init only");
  }
  if (hasLearnFlags(values) && command !== "learn") {
    throw new UsageError("--rule, --why, --path, --before, --after, --scope, and --forbid are for learn only");
  }

  const agent = (values.agent ?? io.env.ONCEFIX_AGENT ?? "").trim();
  if (!agent) throw new UsageError("name the agent with --agent or ONCEFIX_AGENT");

  if (command === "init") {
    if (!isInitAgent(agent)) {
      throw new UsageError(`init supports --agent ${SUPPORTED_INIT_AGENTS.join(", ")} (got ${agent})`);
    }
    const dir = (values.dir ?? io.cwd ?? process.cwd()).trim();
    if (!dir) throw new UsageError("--dir must be a non-empty path");
    const init = initAgentConfig({ agent, dir, force: values.force === true });
    if (!init.ok) {
      if (init.reason === "conflict") {
        return {
          code: 1,
          stdout: "",
          stderr: [
            "oncefix init: refused to overwrite existing file(s); pass --force to replace whole file(s):",
            ...init.existing.map((file) => `- ${file}`),
            "",
          ].join("\n"),
        };
      }
      if (init.reason === "invalid-dir") throw new UsageError(init.message);
      return { code: 1, stdout: "", stderr: `oncefix init: ${init.message}\n` };
    }
    return {
      code: 0,
      stdout: [
        `oncefix init: wrote ${init.agent} setup in ${init.dir}`,
        ...init.written.map((file) => `- ${file}`),
        "Next steps:",
        ...init.nextSteps.map((step) => `- ${step}`),
        "",
      ].join("\n"),
      stderr: "",
    };
  }

  const store = io.store ?? mekoFrom(io.env, io.fetch);
  const ledger = new Ledger(store);

  if (command === "recall") {
    const task = (values.task ?? taskFrom(io.stdin, values.hook === true)).trim();
    // A hook with no prompt to search on adds nothing, quietly: the person's prompt goes on as typed.
    if (!task && values.hook) return { code: 0, stdout: "", stderr: "" };
    if (!task) throw new UsageError("give the task with --task or on stdin");
    const hits = await ledger.recall({ task, agent });
    if (!hits.length) return { code: 0, stdout: "", stderr: "" };
    const context = ["Team lessons that may apply to this task (oncefix):", ...hits.map(describeHit), ""].join("\n");
    if (!values.hook) return { code: 0, stdout: context, stderr: "" };
    // The reply shape Claude Code and Codex both read from a UserPromptSubmit hook.
    const reply = { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: context } };
    return { code: 0, stdout: JSON.stringify(reply) + "\n", stderr: "" };
  }
  if (command === "learn") {
    // On the CLI (`src/main.ts`), learn flags skip reading stdin so open pipes never hang; programmatic callers
    // passing both flags and stdin still get an explicit error rather than silently ignoring stdin.
    const useFlags = hasLearnFlags(values);
    if (useFlags && io.stdin.trim()) {
      throw new UsageError("pass a correction either as flags (--rule/--path/--before/--after) or as JSON on stdin, not both");
    }
    const correction = useFlags ? correctionFromFlags(values) : correctionFrom(io.stdin);
    const captured = captureLesson(correction);
    if (!captured.ok) {
      const problems = captured.problems.map((p) => `- ${p.pattern}: ${p.problem}${p.line ? ` (${p.line})` : ""}`);
      return { code: 1, stdout: "", stderr: ["oncefix learn: nothing saved", ...problems, ""].join("\n") };
    }
    const notes = captured.notes.includes("no-automatic-check")
      ? ["No pattern could be proposed, so reviews will list this lesson for the agent to check. Add forbid to make it automatic."]
      : [];
    if (values["dry-run"]) {
      const text = formatLesson({ ...captured.lesson, learnedFrom: agent });
      return { code: 0, stdout: ["oncefix learn: would save (dry run)", text, ...notes, ""].join("\n"), stderr: "" };
    }
    const { id, lesson } = await ledger.learn(captured.lesson, { agent });
    return { code: 0, stdout: [`oncefix learn: saved ${id}`, formatLesson(lesson), ...notes, ""].join("\n"), stderr: "" };
  }
  if (command === "review") {
    if (!readDiff(io.stdin).paths.length) return { code: 0, stdout: "oncefix review: pass, nothing staged\n", stderr: "" };
    const review = await new Reviewer(ledger, store).review({ diff: io.stdin, agent });
    const lines = [
      review.verdict === "block"
        ? `oncefix review: block, ${review.findings.length} added line(s) repeat a team lesson`
        : "oncefix review: pass",
      ...review.findings.map(
        (f) => `- ${f.path}:${f.line} ${f.text.trim()}\n  breaks "${f.rule}" [${f.lessonId}]${f.why ? ` because ${f.why}` : ""} (learned from ${f.learnedFrom || "unknown"})`,
      ),
      ...(review.toConfirm.length
        ? ["Check these yourself, they have no automatic check:", ...review.toConfirm.map((c) => `- ${c.rule} [${c.lessonId}]`)]
        : []),
      ...(review.conversationId ? [`Trace: Meko conversation ${review.conversationId}${review.artifact ? `, audit report oncefix-review-${review.conversationId}.md` : ""}`] : []),
      "",
    ];
    const stderr = review.traceProblems.map((problem) => `oncefix: ${problem}\n`).join("");
    return { code: review.verdict === "block" ? 1 : 0, stdout: lines.join("\n"), stderr };
  }
  if (command === "report") {
    const limit = values.limit === undefined ? 50 : Number(values.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new UsageError("--limit is a whole number from 1 to 500");
    const report = await teamReport(store, { agent, limit });
    const lines = [
      `oncefix report: ${report.reviews} review(s), ${report.blocked} blocked` +
        [
          report.pending && `${report.pending} still being written`,
          report.unreadable && `${report.unreadable} could not be read`,
          report.truncated && `most recent ${limit} only`,
        ]
          .filter(Boolean)
          .map((note) => `; ${note}`)
          .join(""),
      ...report.lessons.map((row) => {
        const others = row.agents.filter((name) => name !== row.learnedFrom);
        return `- "${row.rule}" [${row.lesson}] blocked ${row.blocks} time(s); learned from ${row.learnedFrom || "unknown"}${others.length ? `, saved ${others.join(", ")} (${row.savedOthers} time(s))` : ", saved no other agent yet"}`;
      }),
      "",
    ];
    return { code: 0, stdout: lines.join("\n"), stderr: "" };
  }
  if (command === "gaps") {
    const gaps = await store.weakSearches({ agentId: agent });
    if (!gaps.length) return { code: 0, stdout: "oncefix gaps: no weak searches to cover\n", stderr: "" };
    const lines = [
      "oncefix gaps: searches that found little; a lesson (oncefix learn) or a written standard would cover them",
      ...gaps.map((gap) => `- "${gap.search}" (asked ${gap.count} time${gap.count === 1 ? "" : "s"}${gap.detail ? `, ${gap.detail}` : ""})`),
      "",
    ];
    return { code: 0, stdout: lines.join("\n"), stderr: "" };
  }
  throw new UsageError(USAGE);
}
