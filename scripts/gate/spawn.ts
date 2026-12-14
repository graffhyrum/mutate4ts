import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export async function writeSelectionFiles(
  files: string,
  renames: string,
): Promise<readonly [string, string]> {
  const dir = await mkdtemp(path.join(tmpdir(), "mutate4ts-commit-"));
  const filesPath = path.join(dir, "files");
  const renamesPath = path.join(dir, "renames");
  await Bun.write(filesPath, files);
  await Bun.write(renamesPath, renames);
  return [filesPath, renamesPath];
}

export async function bunSpawn(
  argv: readonly string[],
): Promise<readonly [number, string, string]> {
  const proc = Bun.spawn([...argv], {
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: spawnEnv(process.env),
  });
  const stdout = await new Response(proc.stdout).text();
  const stderr = await new Response(proc.stderr).text();
  return [exitCode(await proc.exited), stdout, stderr];
}

export function spawnEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  return withBin(stringEnv(source));
}

function withBin(env: Record<string, string>): Record<string, string> {
  const binDir = fileURLToPath(new URL("../../node_modules/.bin", import.meta.url));
  const next = { ...env };
  const key = env.PATH === undefined && env.Path !== undefined ? "Path" : "PATH";
  const current = next[key] ?? "";
  if (current.split(path.delimiter).includes(binDir)) return next;
  next[key] = current.length === 0 ? binDir : `${binDir}${path.delimiter}${current}`;
  return next;
}

function stringEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  const copy: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value !== "string") continue;
    copy[key] = value;
  }
  return copy;
}

function exitCode(code: number | null): number {
  if (code === null) return 1;
  return code;
}
