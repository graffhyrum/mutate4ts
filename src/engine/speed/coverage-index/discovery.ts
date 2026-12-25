import { readdir, stat } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { testPositionals } from "../bun-args.ts";

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", ".mutate4ts-cache"]);
const TEST_FILE = /(?:\.test|\.spec|_test|_spec)\.[cm]?[jt]sx?$/;
const ESCAPE = "\u001b";
const ANSI_COLOR = new RegExp(`${ESCAPE}\\[[0-9;]*m`, "g");

export async function discoverTestFiles(projectRoot: string, command: readonly string[]) {
  const positionals = testPositionals(command.slice(2));

  const all = await walkTests(projectRoot);

  if (positionals.length === 0) return all;

  const picked = new Set<string>();

  for (const positional of positionals) {
    for (const file of await expandPositional(projectRoot, all, positional)) picked.add(file);
  }

  return [...picked].sort();
}

export async function coverageDirectory(root: string) {
  const bunfig = Bun.file(join(root, "bunfig.toml"));

  if (!(await bunfig.exists())) return "coverage";

  for (const line of (await bunfig.text()).split("\n")) {
    const match = /^coverageDir\s*=\s*(.+)$/.exec(stripComment(line).trim());
    const raw = match?.[1]?.trim();

    if (raw === undefined || raw.length === 0) continue;

    const quoted = /^(["'])(.*)\1$/.exec(raw);

    return quoted?.[2] ?? raw;
  }

  return "coverage";
}

function stripComment(line: string) {
  let quote = "";

  for (let index = 0; index < line.length; index++) {
    const char = line[index];

    if (quote !== "") {
      if (char === quote) quote = "";

      continue;
    }

    if (char === '"' || char === "'") quote = char;
    else if (char === "#") return line.slice(0, index);
  }

  return line;
}

export function coverageFailed(exitCode: number, timedOut: boolean, output: string) {
  if (timedOut || exitCode === 0) return timedOut;

  return failureCount(output) !== 0;
}

export function splitRoundRobin(files: readonly string[], workers: number) {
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
) {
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

export function freezeHits(hits: Map<string, Map<number, Set<string>>>) {
  const frozen = new Map<string, Map<number, readonly string[]>>();

  for (const [file, lines] of hits) {
    const byLine = new Map<number, readonly string[]>();

    for (const [line, tests] of lines) byLine.set(line, [...tests].sort());

    frozen.set(file, byLine);
  }

  return frozen;
}

async function walkTests(root: string) {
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

async function expandPositional(root: string, all: readonly string[], positional: string) {
  const abs = isAbsolute(positional) ? positional : join(root, positional);

  const info = await stat(abs).catch(() => null);

  if (info?.isFile()) return [normalizeKey(relative(root, abs))];

  if (info?.isDirectory()) {
    const prefix = normalizeKey(relative(root, abs));

    return all.filter((file) => file === prefix || file.startsWith(`${prefix}/`));
  }

  return all.filter((file) => file.includes(positional));
}

function failureCount(output: string) {
  const plain = output.replace(ANSI_COLOR, "");
  const matches = [...plain.matchAll(/^\s*(\d+)\s+fail\s*$/gm)];
  const raw = matches.at(-1)?.[1];

  if (raw === undefined) return null;

  const count = Number(raw);

  return Number.isNaN(count) ? null : count;
}

function normalizeKey(filePath: string) {
  const posix = filePath.replaceAll("\\", "/");

  return posix.startsWith("./") ? posix.slice(2) : posix;
}
