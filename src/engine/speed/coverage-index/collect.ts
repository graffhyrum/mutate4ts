import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { BaselineFailedError, SpawnError } from "../../io/baseline.ts";
import { killActiveProcesses } from "../../run/timeout.ts";
import { runTest } from "../../run/runner.ts";
import { coverageArgv } from "../bun-args.ts";
import { MemoryGate } from "../budget/budget.ts";
import { createSandbox, type ProjectSandbox } from "../sandbox.ts";
import { coverageKey, loadCoverageCache, saveCoverageCache } from "./cache.ts";
import { discoverTestFiles } from "./discovery.ts";
import { CoverageIndex } from "./index.ts";
import { parseLcov } from "./lcov.ts";

const COVERAGE_TIMEOUT_MS = 180_000;
const ESCAPE = "\u001b";
const ANSI_COLOR = new RegExp(`${ESCAPE}\\[[0-9;]*m`, "g");

export async function collectCoverage(input: {
  readonly projectRoot: string;
  readonly command: readonly string[];
  readonly concurrency: number;
  readonly gate?: MemoryGate;
  readonly noCache?: boolean;
}) {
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

export function isBunTestCommand(command: readonly string[]) {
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
) {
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
) {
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
) {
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

async function resolveRoot(path: string) {
  try {
    return await realpath(path);
  } catch {
    return path;
  }
}

async function coverageDirectory(root: string) {
  const bunfig = Bun.file(join(root, "bunfig.toml"));

  if (!(await bunfig.exists())) return "coverage";

  const match = (await bunfig.text()).match(
    /coverageDir\s*=\s*["']?([^"'\n#]+?)["']?\s*(?:#.*)?$/m,
  );

  const dir = match?.[1]?.trim();

  return dir !== undefined && dir.length > 0 ? dir : "coverage";
}

function coverageFailed(exitCode: number, timedOut: boolean, output: string) {
  if (timedOut || exitCode === 0) return timedOut;

  return failureCount(output) !== 0;
}

function splitRoundRobin(files: readonly string[], workers: number) {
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

function addHit(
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

function freezeHits(hits: Map<string, Map<number, Set<string>>>) {
  const frozen = new Map<string, Map<number, readonly string[]>>();

  for (const [file, lines] of hits) {
    const byLine = new Map<number, readonly string[]>();

    for (const [line, tests] of lines) byLine.set(line, [...tests].sort());

    frozen.set(file, byLine);
  }

  return frozen;
}

function failureCount(output: string) {
  const plain = output.replace(ANSI_COLOR, "");
  const matches = [...plain.matchAll(/^\s*(\d+)\s+fail\s*$/gm)];
  const raw = matches.at(-1)?.[1];

  if (raw === undefined) return null;

  const count = Number(raw);

  return Number.isNaN(count) ? null : count;
}
