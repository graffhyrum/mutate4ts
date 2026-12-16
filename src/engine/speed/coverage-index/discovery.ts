import { readdir, stat } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { testPositionals } from "../bun-args.ts";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", ".mutate4ts-cache"]);
const TEST_FILE = /(?:\.test|\.spec|_test|_spec)\.[cm]?[jt]sx?$/;

export async function discoverTestFiles(
  projectRoot: string,
  command: readonly string[],
): Promise<string[]> {
  const positionals = testPositionals(command.slice(2));
  const all = await walkTests(projectRoot);
  if (positionals.length === 0) return all;
  const picked = new Set<string>();
  for (const positional of positionals) {
    for (const file of await expandPositional(projectRoot, all, positional)) picked.add(file);
  }
  return [...picked].sort();
}

export async function coverageDirectory(root: string): Promise<string> {
  const bunfig = Bun.file(join(root, "bunfig.toml"));
  if (!(await bunfig.exists())) return "coverage";
  const match = (await bunfig.text()).match(
    /coverageDir\s*=\s*["']?([^"'\n#]+?)["']?\s*(?:#.*)?$/m,
  );
  const dir = match?.[1]?.trim();
  return dir !== undefined && dir.length > 0 ? dir : "coverage";
}

export function coverageFailed(exitCode: number, timedOut: boolean, output: string): boolean {
  if (timedOut || exitCode === 0) return timedOut;
  return failureCount(output) !== 0;
}

export function splitRoundRobin(files: readonly string[], workers: number): string[][] {
  const slices: string[][] = [];
  for (let i = 0; i < workers; i++) slices.push([]);
  for (let index = 0; index < files.length; index++) {
    const file = files[index];
    const slice = slices[index % workers];
    if (file === undefined || slice === undefined) continue;
    slice.push(file);
  }
  return slices;
}

export function addHit(
  hits: Map<string, Map<number, Set<string>>>,
  source: string,
  lines: ReadonlySet<number>,
  testFile: string,
): void {
  let byLine = hits.get(source);
  if (byLine === undefined) {
    byLine = new Map();
    hits.set(source, byLine);
  }
  for (const line of lines) {
    let tests = byLine.get(line);
    if (tests === undefined) {
      tests = new Set();
      byLine.set(line, tests);
    }
    tests.add(testFile);
  }
}

export function freezeHits(
  hits: Map<string, Map<number, Set<string>>>,
): Map<string, Map<number, readonly string[]>> {
  const frozen = new Map<string, Map<number, readonly string[]>>();
  for (const [file, lines] of hits) {
    const byLine = new Map<number, readonly string[]>();
    for (const [line, tests] of lines) byLine.set(line, [...tests].sort());
    frozen.set(file, byLine);
  }
  return frozen;
}

async function walkTests(root: string): Promise<string[]> {
  const names = await readdir(root, { recursive: true });
  const files: string[] = [];
  for (const name of names) {
    const abs = isAbsolute(name) ? name : join(root, name);
    const rel = normalizeKey(relative(root, abs));
    const parts = rel.split("/");
    if (parts.some((part) => SKIP_DIRS.has(part))) continue;
    if (parts[0] === "coverage") continue;
    if (!TEST_FILE.test(rel)) continue;
    files.push(rel);
  }
  files.sort();
  return files;
}

async function expandPositional(
  root: string,
  all: readonly string[],
  positional: string,
): Promise<readonly string[]> {
  const abs = isAbsolute(positional) ? positional : join(root, positional);
  const info = await stat(abs).catch(() => null);
  if (info?.isFile()) return [normalizeKey(relative(root, abs))];
  if (info?.isDirectory()) {
    const prefix = normalizeKey(relative(root, abs));
    return all.filter((file) => file === prefix || file.startsWith(`${prefix}/`));
  }
  return all.filter((file) => file.includes(positional));
}

function failureCount(output: string): number | null {
  const plain = output.replace(/\u001b\[[0-9;]*m/g, "");
  const matches = [...plain.matchAll(/^\s*(\d+)\s+fail\s*$/gm)];
  const raw = matches.at(-1)?.[1];
  if (raw === undefined) return null;
  const count = Number(raw);
  return Number.isNaN(count) ? null : count;
}

function normalizeKey(filePath: string): string {
  const posix = filePath.replaceAll("\\", "/");
  return posix.startsWith("./") ? posix.slice(2) : posix;
}
