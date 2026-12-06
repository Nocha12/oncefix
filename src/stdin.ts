export const LEARN_FLAG_NAMES = ["--rule", "--why", "--path", "--before", "--after", "--scope", "--forbid"] as const;

const VALUE_FLAGS = new Set([
  "--agent",
  "--task",
  "--limit",
  "--rule",
  "--why",
  "--path",
  "--before",
  "--after",
  "--scope",
  "--forbid",
  "--dir",
]);

/** Checks whether any flag in `names` appears as an option (not a value, and before `--`) in `argv.slice(1)`. */
export function hasCliFlag(argv: readonly string[], names: readonly string[]): boolean {
  const wanted = new Set(names);
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--") break;
    const eq = arg.indexOf("=");
    const flag = eq === -1 ? arg : arg.slice(0, eq);
    if (wanted.has(flag)) return true;
    // Skip the next token when this flag consumes a separate value argument.
    if (eq === -1 && VALUE_FLAGS.has(flag)) i += 1;
  }
  return false;
}

/**
 * Strict allowlist of CLI invocations that actually read stdin.
 * Returning false for everything else (init, report, gaps, --help, unknown commands, and flag-driven
 * recall/learn) ensures agent tools that leave stdin open never hang the process.
 */
export function needsStdin(argv: readonly string[], isTTY: boolean): boolean {
  if (isTTY) return false;
  const command = argv[0];
  if (command === "review") return true;
  if (command === "recall") return !hasCliFlag(argv, ["--task"]);
  if (command === "learn") return !hasCliFlag(argv, LEARN_FLAG_NAMES);
  return false;
}
