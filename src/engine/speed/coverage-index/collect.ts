import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { BaselineFailedError, SpawnError } from "../../io/baseline.ts";
import { killActiveProcesses, runTest } from "../../run/runner.ts";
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
  const boxes: ProjectSandbox[] = [];
  for (let index = 0; index < Math.max(1, input.concurrency); index++)
    boxes.push(await createSandbox(input.projectRoot));
  try {
    const measured = boxes[0];
    if (measured === undefined) throw new Error("no coverage sandbox");
    const key = await coverageKey(measured.root, input.command);
    const cached =
      input.noCache === true
        ? null
        : await loadCoverageCache(input.projectRoot, input.command, key);
    if (cached !== null) return cached;
    const testFiles = await discoverTestFiles(measured.root, input.command);
    if (testFiles.length === 0) throw new BaselineFailedError({ exitCode: 1 });
    const admitted =
      input.gate === undefined ? input.concurrency : await input.gate.admit(input.concurrency);
    const workers = Math.max(1, Math.min(admitted, testFiles.length));
    const hits = new Map<string, Map<number, Set<string>>>();
    const durations = new Map<string, number>();
    await runCoverage(input, boxes.slice(0, workers), testFiles, hits, durations);
    const index = new CoverageIndex(measured.root, freezeHits(hits), durations);
    await saveCoverageCache(input.projectRoot, input.command, index, key);
    return index;
  } finally {
    await Promise.all(boxes.map((box) => box.remove()));
  }
}

export function isBunTestCommand(command: readonly string[]): boolean {
  const bin = command[0] ?? "";
  const slash = Math.max(bin.lastIndexOf("/"), bin.lastIndexOf("\\"));
  const name = slash === -1 ? bin : bin.slice(slash + 1);
  return name === "bun" && command[1] === "test";
}

async function runCoverage(
  input: {
    readonly command: readonly string[];
    readonly gate?: MemoryGate;
  },
  boxes: readonly ProjectSandbox[],
  testFiles: readonly string[],
  hits: Map<string, Map<number, Set<string>>>,
  durations: Map<string, number>,
): Promise<void> {
  const controller = new AbortController();
  try {
    const slices = splitRoundRobin(testFiles, boxes.length);
    const settled = await Promise.allSettled(
      slices.map((slice, index) =>
        coverSlice(
          boxes[index],
          input.command,
          slice,
          hits,
          durations,
          input.gate,
          controller.signal,
          controller,
        ),
      ),
    );
    const failure = settled.find((item) => item.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
  } finally {
    controller.abort();
  }
}

async function coverSlice(
  box: ProjectSandbox | undefined,
  command: readonly string[],
  files: readonly string[],
  hits: Map<string, Map<number, Set<string>>>,
  durations: Map<string, number>,
  gate: MemoryGate | undefined,
  signal: AbortSignal,
  controller: AbortController,
): Promise<void> {
  if (box === undefined) return;
  for (const file of files) {
    if (signal.aborted) return;
    if (gate !== undefined) await gate.acquire(signal);
    try {
      const measured = await coverFile(box, command, file, signal);
      gate?.observe(measured.peakRssKb);
      durations.set(file, measured.durationMs);
      for (const [source, lines] of measured.hits) addHit(hits, source, lines, file);
    } catch (error) {
      killActiveProcesses();
      controller.abort();
      throw error;
    } finally {
      gate?.release();
    }
  }
}

async function coverFile(
  box: ProjectSandbox,
  command: readonly string[],
  testFile: string,
  signal: AbortSignal,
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
      signal,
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
