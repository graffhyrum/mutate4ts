import path from "node:path";

const HOOKS = ".githooks";

export function main(): number {
  return setupHooks(process.cwd());
}

export function setupHooks(root: string): number {
  const top = gitRoot(root);
  if (top === undefined) return 0;
  if (path.resolve(top) !== path.resolve(root)) return 0;
  const set = git(["config", "core.hooksPath", HOOKS], root);
  if (set === undefined) return 0;
  const code = exitCodeOf(set.exitCode);
  if (code === 0) return 0;
  const stderr = gitText(set.stderr);
  if (stderr !== "") process.stderr.write(ended(stderr));
  return code;
}

export function gitRoot(root: string): string | undefined {
  const result = git(["rev-parse", "--show-toplevel"], root);
  if (result === undefined) return undefined;
  if (exitCodeOf(result.exitCode) !== 0) return undefined;
  const text = gitText(result.stdout);
  if (text === "") return undefined;
  return text;
}

function git(args: readonly string[], root: string): ReturnType<typeof Bun.spawnSync> | undefined {
  try {
    return Bun.spawnSync(["git", ...args], {
      cwd: root,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
  } catch {
    return undefined;
  }
}

export function exitCodeOf(code: number | null): number {
  if (code === null) return 1;
  return code;
}

export function gitText(stdout: unknown): string {
  const value = typeof stdout === "string" ? stdout : String(stdout);
  if (value.endsWith("\r\n")) return value.slice(0, -2);
  if (value.endsWith("\n")) return value.slice(0, -1);
  return value;
}

function ended(text: string): string {
  if (text.endsWith("\n")) return text;
  return `${text}\n`;
}

if (import.meta.main) process.exit(main());
