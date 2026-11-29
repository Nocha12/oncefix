export interface AddedLine {
  path: string;
  /** Line number in the new version of the file. */
  line: number;
  text: string;
}

/** Git quotes a path with non-ASCII or special characters as a C string with octal bytes: "b/caf\303\251.md". */
const unquote = (path: string) => {
  if (!path.startsWith('"') || !path.endsWith('"')) return path;
  const bytes: number[] = [];
  const named: Record<string, number> = { n: 10, t: 9, r: 13, b: 8, f: 12, a: 7, v: 11, '"': 34, "\\": 92 };
  const inner = path.slice(1, -1);
  for (let i = 0; i < inner.length; i++) {
    const char = inner[i]!;
    if (char !== "\\") {
      bytes.push(...Buffer.from(char, "utf8"));
      continue;
    }
    const octal = /^[0-7]{3}/.exec(inner.slice(i + 1));
    if (octal) {
      bytes.push(parseInt(octal[0], 8));
      i += 3;
    } else {
      const next = inner[i + 1] ?? "";
      bytes.push(named[next] ?? next.charCodeAt(0));
      i += 1;
    }
  }
  return Buffer.from(bytes).toString("utf8");
};

/** Added lines of a unified diff, with the paths of every file the diff leaves in place. */
export function readDiff(diff: string): { paths: string[]; added: AddedLine[] } {
  const paths: string[] = [];
  const added: AddedLine[] = [];
  let path: string | null = null;
  let line = 0;
  let inHunk = false;
  for (const raw of diff.split(/\r?\n/)) {
    if (raw.startsWith("+++ ")) {
      const target = unquote(raw.slice(4).trim());
      path = target === "/dev/null" ? null : target.replace(/^b\//, "");
      if (path) paths.push(path);
      inHunk = false;
    } else if (raw.startsWith("--- ") && !inHunk) {
      continue;
    } else if (raw.startsWith("@@")) {
      const start = /\+(\d+)/.exec(raw);
      line = start ? Number(start[1]) : 0;
      inHunk = true;
    } else if (raw.startsWith("diff ")) {
      inHunk = false;
    } else if (inHunk && path) {
      if (raw.startsWith("+")) added.push({ path, line: line++, text: raw.slice(1) });
      else if (raw.startsWith(" ")) line++;
    }
  }
  return { paths, added };
}
