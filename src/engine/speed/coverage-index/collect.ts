import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { BaselineFailedError, SpawnError } from "../../io/baseline.ts";
import { runTest } from "../../run/runner.ts";
import { coverageArgv } from "../bun-args.ts";
import { MemoryGate } from "../budget/budget.ts";
import { createSandbox, type ProjectSandbox } from "../sandbox.ts";
import { coverageKey, loadCoverageCache, saveCoverageCache } from "./cache.ts";
import {
  addHit,
  coverageDirectory,
  coverageFailed,
  discoverTestFiles,
  freezeHits,
  splitRoundRobin,
} from "./discovery.ts";
import { CoverageIndex } from "./index.ts";
import { parseLcov } from "./lcov.ts";

const COVERAGE_TIMEOUT_MS = 180_000;

export async function collectCoverage(input: {
  readonly projectRoot: string;
  readonly command: readonly string[];
  readonly concurrency: number;
  readonly gate?: MemoryGate;
  readonly noCache?: boolean;
}): Promise<CoverageIndex> {
  const key = await coverageKey(input.projectRoot, input.command);
  const cached =
    input.noCache === true ? null : await loadCoverageCache(input.projectRoot, input.command, key);
  if (cached !== null) return cached;
  const testFiles = await discoverTestFiles(input.projectRoot, input.command);
  if (testFiles.length === 0) throw new BaselineFailedError({ exitCode: 1 });
  const hits = new Map<string, Map<number, Set<string>>>();
  const durations = new Map<string, number>();
  await runCoverage(input, testFiles, hits, durations);
  const index = new CoverageIndex(input.projectRoot, freezeHits(hits), durations);
  await saveCoverageCache(input.projectRoot, input.command, index, key);
  return index;
}

export function isBunTestCommand(command: readonly string[]): boolean {
  const bin = command[0] ?? "";
  const slash = Math.max(bin.lastIndexOf("/"), bin.lastIndexOf("\\"));
  const name = slash === -1 ? bin : bin.slice(slash + 1);
  return name === "bun" && command[1] === "test";
}

async function runCoverage(
  input: {
    readonly projectRoot: string;
    readonly command: readonly string[];
    readonly concurrency: number;
    readonly gate?: MemoryGate;
  },
  testFiles: readonly string[],
  hits: Map<string, Map<number, Set<string>>>,
  durations: Map<string, number>,
): Promise<void> {
  const admitted =
    input.gate === undefined ? input.concurrency : await input.gate.admit(input.concurrency);
  const workers = Math.max(1, Math.min(admitted, testFiles.length));
  const boxes: ProjectSandbox[] = [];
  for (let i = 0; i < workers; i++) boxes.push(await createSandbox(input.projectRoot));
  try {
    const slices = splitRoundRobin(testFiles, workers);
    const settled = await Promise.allSettled(
      slices.map((slice, index) =>
        coverSlice(boxes[index], input.command, slice, hits, durations, input.gate),
      ),
    );
    const failure = settled.find((item) => item.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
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
  gate?: MemoryGate,
): Promise<void> {
  if (box === undefined) return;
  for (const file of files) {
    if (gate !== undefined) await gate.acquire();
    try {
      const measured = await coverFile(box, command, file);
      gate?.observe(measured.peakRssKb);
      durations.set(file, measured.durationMs);
      for (const [source, lines] of measured.hits) addHit(hits, source, lines, file);
    } finally {
      gate?.release();
    }
  }
}

async function coverFile(
  box: ProjectSandbox,
  command: readonly string[],
  testFile: string,
): Promise<{
  readonly durationMs: number;
  readonly hits: Map<string, Set<number>>;
  readonly peakRssKb: number;
}> {
  const started = performance.now();
  const argv = coverageArgv(command, testFile);
  let run;
  try {
    run = await runTest({
      command: argv,
      timeoutMs: COVERAGE_TIMEOUT_MS,
      cwd: box.root,
      bail: false,
    });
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
  const realRoot = await resolveRoot(box.root);
  return {
    durationMs: performance.now() - started,
    hits: parseLcov(text, [box.root, realRoot]),
    peakRssKb: run.peakRssKb,
  };
}

async function resolveRoot(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return path;
  }
}
