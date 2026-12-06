import { runCli } from "./cli";
import { needsStdin } from "./stdin";

const argv = process.argv.slice(2);
const hook = argv[0] === "recall" && argv.includes("--hook");
/** A hook's JSON arrives at once; an agent that never closes stdin must not keep the prompt waiting. */
const HOOK_STDIN_MS = 2_000;

const readStdin = async () => {
  if (!needsStdin(argv, Boolean(process.stdin.isTTY))) return "";
  const chunks: Buffer[] = [];
  const read = (async () => {
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  })();
  if (!hook) await read;
  else await Promise.race([read, new Promise((done) => setTimeout(done, HOOK_STDIN_MS).unref())]);
  return Buffer.concat(chunks).toString("utf8");
};

const result = await runCli(argv, { stdin: await readStdin(), env: process.env, cwd: process.cwd() });
process.stdout.write(result.stdout);
process.stderr.write(result.stderr);
process.exitCode = result.code;
// A hook that gave up must not linger on an open request or stdin after answering.
if (hook) process.stdout.write("", () => process.exit(result.code));
