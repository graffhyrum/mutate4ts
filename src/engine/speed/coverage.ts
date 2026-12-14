import { readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { BaselineFailedError, SpawnError } from "../io/baseline.ts";
import { runTestCommand } from "../run/runner.ts";
import { coverageArgv, testPositionals } from "./bun-args.ts";
import { createSandbox, type ProjectSandbox } from "./sandbox.ts";

const COVERAGE_TIMEOUT_MS = 180_000;
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "coverage", ".mutate4ts-cache"]);
const TEST_FILE = /(?:\.test|\.spec|_test|_spec)\.[cm]?[jt]sx?$/;

export async function collectCoverage(input: {
  readonly projectRoot: string;
  readonly command: readonly string[];
  readonly concurrency: number;
}): Promise<CoverageIndex> {
  const testFiles = await discoverTestFiles(input.projectRoot, input.command);
  if (testFiles.length === 0) throw new BaselineFailedError({ exitCode: 1 });
  const hits = new Map<string, Map<number, Set<string>>>();
  const durations = new Map<string, number>();
  await runCoverage(input, testFiles, hits, durations);
  return new CoverageIndex(input.projectRoot, freezeHits(hits), durations);
}

export function isBunTestCommand(command: readonly string[]): boolean {
  const bin = command[0] ?? "";
  const slash = Math.max(bin.lastIndexOf("/"), bin.lastIndexOf("\\"));
  const name = slash === -1 ? bin : bin.slice(slash + 1);
  return name === "bun" && command[1] === "test";
}

export class CoverageIndex {
  readonly #root: string;
  readonly #lines: ReadonlyMap<string, ReadonlyMap<number, readonly string[]>>;
  readonly #durations: ReadonlyMap<string, number>;

  constructor(
    root: string,
    lines: ReadonlyMap<string, ReadonlyMap<number, readonly string[]>>,
    durations: ReadonlyMap<string, number>,
  ) {
    this.#root = root;
    this.#lines = lines;
    this.#durations = durations;
  }

  coveringTests(filePath: string, lines: readonly number[]): readonly string[] {
    return testsForLines(this.#lines, sourceKey(this.#root, filePath), lines);
  }

  durationMs(testFiles: readonly string[]): number {
    return sumDurations(this.#durations, testFiles);
  }
}

async function discoverTestFiles(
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

async function runCoverage(
  input: {
    readonly projectRoot: string;
    readonly command: readonly string[];
    readonly concurrency: number;
  },
  testFiles: readonly string[],
  hits: Map<string, Map<number, Set<string>>>,
  durations: Map<string, number>,
): Promise<void> {
  const workers = Math.max(1, Math.min(input.concurrency, testFiles.length));
  const boxes: ProjectSandbox[] = [];
  for (let i = 0; i < workers; i++) boxes.push(await createSandbox(input.projectRoot));
  try {
    const slices = splitRoundRobin(testFiles, workers);
    await Promise.all(
      slices.map((slice, index) => coverSlice(boxes[index], input.command, slice, hits, durations)),
    );
  } finally {
    await Promise.all(boxes.map((box) => box.remove()));
  }
}

async function coverSlice(
  box: ProjectSandbox | undefined,
  command: readonly string[],
  files: readonly string[],
  hits: Map<string, Map<number, Set<string>>>,
  durations: Map<string, number>,
): Promise<void> {
  if (box === undefined) return;
  for (const file of files) {
    const measured = await coverFile(box, command, file);
    durations.set(file, measured.durationMs);
    for (const [source, lines] of measured.hits) addHit(hits, source, lines, file);
  }
}

async function coverFile(
  box: ProjectSandbox,
  command: readonly string[],
  testFile: string,
): Promise<{ readonly durationMs: number; readonly hits: Map<string, Set<number>> }> {
  const started = performance.now();
  const argv = coverageArgv(command, testFile);
  let run;
  try {
    run = runTestCommand(argv, COVERAGE_TIMEOUT_MS, { cwd: box.root });
  } catch (cause) {
    throw new SpawnError({ command: argv, cause });
  }
  const output = `${run.stdout}\n${run.stderr}`;
  if (coverageFailed(run.exitCode, run.timedOut, output)) {
    throw new BaselineFailedError({ exitCode: run.exitCode });
  }
  const lcovPath = join(box.root, await coverageDirectory(box.root), "lcov.info");
  const lcovFile = Bun.file(lcovPath);
  const text = (await lcovFile.exists()) ? await lcovFile.text() : "";
  const realRoot = await realpath(box.root).catch(() => box.root);
  return { durationMs: performance.now() - started, hits: parseLcov(text, [box.root, realRoot]) };
}

function splitRoundRobin(files: readonly string[], workers: number): string[][] {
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

async function walkTests(root: string): Promise<string[]> {
  const names = await readdir(root, { recursive: true });
  const files: string[] = [];
  for (const name of names) {
    const abs = isAbsolute(name) ? name : join(root, name);
    const rel = normalizeKey(relative(root, abs));
    if (rel.split("/").some((part) => SKIP_DIRS.has(part))) continue;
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

async function coverageDirectory(root: string): Promise<string> {
  const bunfig = Bun.file(join(root, "bunfig.toml"));
  if (!(await bunfig.exists())) return "coverage";
  const match = (await bunfig.text()).match(
    /coverageDir\s*=\s*["']?([^"'\n#]+?)["']?\s*(?:#.*)?$/m,
  );
  const dir = match?.[1]?.trim();
  return dir !== undefined && dir.length > 0 ? dir : "coverage";
}

function coverageFailed(exitCode: number, timedOut: boolean, output: string): boolean {
  if (timedOut || exitCode === 0) return timedOut;
  return failureCount(output) !== 0;
}

function failureCount(output: string): number | null {
  const plain = output.replace(/\u001b\[[0-9;]*m/g, "");
  const matches = [...plain.matchAll(/^\s*(\d+)\s+fail\s*$/gm)];
  const raw = matches.at(-1)?.[1];
  if (raw === undefined) return null;
  const count = Number(raw);
  return Number.isNaN(count) ? null : count;
}

function parseLcov(text: string, roots: readonly string[]): Map<string, Set<number>> {
  const hits = new Map<string, Set<number>>();
  let current: string | null = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    current = nextRecord(hits, current, line, roots);
  }
  return hits;
}

function nextRecord(
  hits: Map<string, Set<number>>,
  current: string | null,
  line: string,
  roots: readonly string[],
): string | null {
  if (line.startsWith("SF:")) return coverageFileKey(line.slice(3), roots);
  if (line === "end_of_record") return null;
  if (current === null || !line.startsWith("DA:")) return current;
  recordHit(hits, current, line.slice(3));
  return current;
}

function recordHit(hits: Map<string, Set<number>>, file: string, body: string): void {
  const comma = body.indexOf(",");
  if (comma === -1) return;
  const lineNo = Number(body.slice(0, comma));
  const count = Number(body.slice(comma + 1));
  if (!Number.isInteger(lineNo) || !(count > 0)) return;
  let set = hits.get(file);
  if (set === undefined) {
    set = new Set();
    hits.set(file, set);
  }
  set.add(lineNo);
}

function coverageFileKey(sf: string, roots: readonly string[]): string | null {
  const posixSf = sf.trim().replaceAll("\\", "/");
  for (const root of roots) {
    const normalized = root.replaceAll("\\", "/").replace(/\/$/, "");
    if (posixSf.startsWith(`${normalized}/`))
      return cleanRelative(posixSf.slice(normalized.length + 1));
  }
  if (posixSf.startsWith("/")) return null;
  return cleanRelative(posixSf);
}

function cleanRelative(rel: string): string | null {
  const cleaned = rel.startsWith("./") ? rel.slice(2) : rel;
  if (cleaned === "" || cleaned.split("/").includes("..")) return null;
  return cleaned;
}

function addHit(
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

function freezeHits(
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

function testsForLines(
  lines: ReadonlyMap<string, ReadonlyMap<number, readonly string[]>>,
  filePath: string,
  wanted: readonly number[],
): readonly string[] {
  const byLine = lines.get(filePath);
  if (byLine === undefined) return [];
  const tests = new Set<string>();
  for (const line of wanted) {
    const hits = byLine.get(line);
    if (hits === undefined) continue;
    for (const test of hits) tests.add(test);
  }
  return [...tests].sort();
}

function sumDurations(
  durations: ReadonlyMap<string, number>,
  testFiles: readonly string[],
): number {
  let sum = 0;
  for (const file of testFiles) sum += durations.get(file) ?? 0;
  return sum;
}

function sourceKey(root: string, filePath: string): string {
  const abs = isAbsolute(filePath) ? filePath : join(root, filePath);
  return normalizeKey(relative(root, abs));
}

function normalizeKey(filePath: string): string {
  const posix = filePath.replaceAll("\\", "/");
  return posix.startsWith("./") ? posix.slice(2) : posix;
}
