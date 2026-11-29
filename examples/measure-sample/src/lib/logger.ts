/** Structured logs; the collector only reads what goes through here. */
export const logger = {
  info: (message: string, fields: Record<string, unknown> = {}) => write("info", message, fields),
  error: (message: string, fields: Record<string, unknown> = {}) => write("error", message, fields),
};
function write(level: string, message: string, fields: Record<string, unknown>) {
  process.stdout.write(JSON.stringify({ level, message, ...fields, at: Date.now() }) + "\n");
}
