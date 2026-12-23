#!/usr/bin/env bun
import { Effect, Exit } from "effect";
import { parseCliOptions, validateCliContract, type ParsedCli } from "../options/options.ts";
import { reportCliError } from "../options/error.ts";
import { UsageError } from "../../file-contract/paths/path-key.ts";
import { CliExit } from "../exit.ts";
import {
  assertBaselineAbsent,
  assertBaselinePresent,
  readBaselineFile,
} from "../../file-contract/baseline/document.ts";
import { applyRenamesInMemory } from "../../file-contract/baseline/transform.ts";
import { readRenamePairs } from "../../file-contract/paths/read-inputs.ts";
import { selectTargetFiles } from "../../file-contract/selection.ts";
import { scanFile, readFile } from "../../engine/run/scan/scan.ts";
import type { ScanError } from "../../engine/run/scan/scan.ts";
import type { BaselineFailedError, SpawnError } from "../../engine/io/baseline.ts";
import { drainMutationRuns, executeMutations } from "../../engine/run/execute.ts";
import type { FileError } from "../../engine/io/file-ops.ts";
import { formatReport } from "../../engine/score/report.ts";
import { defaultProgress, finalizeRun, verboseProgress } from "./output.ts";
import { registerMutationInterrupt } from "./interrupt.ts";
import { MemoryGate, splitWorkers } from "../../engine/speed/budget/budget.ts";
import { loadResultCache, type ResultCache } from "../../engine/speed/cache/cache.ts";
import { killActiveProcesses } from "../../engine/run/timeout.ts";
import { computeTimeoutMs } from "../../engine/run/timeout.ts";
import { prepareMutationRun, type PreparedRun } from "./prepare/prepare.ts";
import { runScanMode } from "./scan-mode.ts";
import { fatalOutcome } from "../../engine/score/exit-code.ts";
import {
  createAggregatedRun,
  recordFileResults,
  type AggregatedRun,
} from "../../engine/score/count.ts";

export async function runFromArgv(
  argv: readonly string[],
  run: (opts: ParsedCli) => Promise<number> = runMain,
) {
  let opts: ParsedCli;

  try {
    opts = parseCliOptions(argv);
  } catch (err) {
    if (err instanceof CliExit) return err.code;

    throw err;
  }

  return runParsed(opts, run);
}

export async function runParsed(
  opts: ParsedCli,
  run: (opts: ParsedCli) => Promise<number> = runMain,
) {
  try {
    validateCliContract(opts);

    return await run(opts);
  } catch (err) {
    const message =
      err instanceof UsageError ? err.message : err instanceof Error ? err.message : String(err);

    return reportCliError(message, opts.report === "json");
  }
}

export async function runMain(
  opts: ParsedCli,
  buildProgram: typeof buildMultiFileProgram = buildMultiFileProgram,
) {
  let baseline = await readBaselineFile(opts.baselinePath);

  if (opts.seed) await assertBaselineAbsent(opts.baselinePath);

  if (opts.updateBaseline) assertBaselinePresent(baseline);

  const selection = await selectTargetFiles({
    filesFlags: opts.filesFlags,
    filesFrom: opts.filesFrom,
    legacySourceFile: opts.legacySourceFile,
  });

  const renamePairs =
    opts.renamesFrom !== undefined ? await readRenamePairs(opts.renamesFrom, "--renames-from") : [];

  if (baseline && renamePairs.length > 0) {
    baseline = await applyRenamesInMemory(baseline, renamePairs);
  }

  if (opts.scan) {
    return runScanMode(opts, selection.targetKeys);
  }

  const controller = new AbortController();
  const fiber = Effect.runFork(buildProgram(opts, selection.targetKeys, controller.signal));

  registerMutationInterrupt(fiber);

  const exit = await new Promise<Exit.Exit<AggregatedRun, unknown>>((resolve) => {
    fiber.addObserver((value) => resolve(value));
  });

  if (Exit.isFailure(exit)) {
    controller.abort();

    killActiveProcesses();

    await drainMutationRuns();

    const { exitCode, message } = fatalOutcome(exit.cause);

    if (message !== null) console.error(message);

    return exitCode;
  }

  return finalizeRun(opts, baseline, selection.mode === "full", exit.value, selection.targetKeys);
}

export function buildMultiFileProgram(
  opts: ParsedCli,
  targetKeys: readonly string[],
  signal?: AbortSignal,
) {
  const program: Effect.Effect<
    AggregatedRun,
    FileError | ScanError | BaselineFailedError | SpawnError
  > = Effect.gen(function* () {
    const agg = createAggregatedRun();

    if (targetKeys.length === 0) return agg;

    const gate = new MemoryGate();
    const prepared = yield* prepareMutationRun(opts, gate);

    const cache = yield* Effect.promise(() =>
      loadResultCache(process.cwd(), opts.noCache ? "refresh" : "use"),
    );

    const admitted = yield* Effect.promise(() => gate.admit(opts.concurrency));
    const [filesAtOnce, workersPerFile] = splitWorkers(admitted, targetKeys.length);

    yield* Effect.all(
      targetKeys.map((key) =>
        mutateOneFile(
          opts,
          key,
          prepared,
          cache,
          gate,
          workersPerFile,
          agg,
          targetKeys.length === 1,
          signal,
        ),
      ),
      { concurrency: filesAtOnce },
    );

    return agg;
  });

  return program;
}

function mutateOneFile(
  opts: ParsedCli,
  filePath: string,
  prepared: PreparedRun,
  cache: ResultCache,
  gate: MemoryGate,
  workersPerFile: number,
  agg: AggregatedRun,
  singleTarget: boolean,
  signal?: AbortSignal,
) {
  return Effect.gen(function* () {
    const sites = yield* scanFile(filePath, opts.lines);

    if (sites.length === 0) {
      agg.violationsByFile.set(filePath, 0);

      return;
    }

    const original = yield* readFile(filePath);
    const [baselineDurationMs, coverage] = prepared;
    const timeoutMs = computeTimeoutMs(baselineDurationMs, opts.timeoutFactor);

    const onProgress =
      opts.report === "json" ? () => {} : opts.verbose ? verboseProgress : defaultProgress;

    const results = yield* executeMutations({
      sites,
      filePath,
      originalSource: original,
      testCommand: opts.testCommand,
      timeoutMs,
      onProgress,
      concurrency: workersPerFile,
      projectRoot: process.cwd(),
      timeoutFactor: opts.timeoutFactor,
      cache,
      gate,
      signal,
      ...(coverage === undefined ? {} : { coverage }),
    });

    recordFileResults(agg, filePath, results);

    if (opts.report === "human" && (opts.verbose || singleTarget)) {
      yield* Effect.sync(() => console.log(`\n${formatReport(results)}`));
    }
  });
}
