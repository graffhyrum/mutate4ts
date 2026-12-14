#!/usr/bin/env bun
import { Effect, Exit, Fiber } from "effect";
import {
  parseCliOptions,
  exitWithJsonError,
  exitWithUsage,
  validateCliContract,
  type ParsedCli,
} from "../options.ts";
import { UsageError } from "../../file-contract/paths/path-key.ts";
import {
  assertBaselineAbsent,
  assertBaselinePresent,
  applyRenamesInMemory,
  buildSeedBaseline,
  readBaselineFile,
  writeBaselineIfChanged,
} from "../../file-contract/baseline/document.ts";
import type { BaselineDocument } from "../../file-contract/report/types.ts";
import { buildUpdatedBaseline } from "../../file-contract/baseline/update.ts";
import { readRenamePairs } from "../../file-contract/paths/read-inputs.ts";
import {
  baselineWouldFail,
  buildQualityReport,
  formatQualityReportJson,
} from "../../file-contract/report/quality-report.ts";
import { resolveFileSelection } from "../targeting.ts";
import { scanFile, readFile } from "../../engine/run/scan.ts";
import type { ScanError } from "../../engine/run/scan.ts";
import { BaselineFailedError, runBaseline, SpawnError } from "../../engine/io/baseline.ts";
import { executeMutations } from "../../engine/run/execute.ts";
import type { MutationResult } from "../../engine/run/execute.ts";
import type { FileError } from "../../engine/io/file-ops.ts";
import { coverageSuffix, formatReport, indentTestOutput } from "../../engine/score/report.ts";
import { loadResultCache, type ResultCache } from "../../engine/speed/cache.ts";
import {
  collectCoverage,
  isBunTestCommand,
  type CoverageIndex,
} from "../../engine/speed/coverage.ts";
import { computeTimeoutMs } from "../../engine/run/timeout.ts";
import { fatalOutcome } from "../../engine/score/exit-code.ts";
import type { MutationSite } from "../../mutations/registry.ts";
import {
  createAggregatedRun,
  mutationToolExitCode,
  recordFileResults,
  type AggregatedRun,
} from "../../engine/score/count.ts";
import { reportExitCode, type QualityReport } from "../../file-contract/report/types.ts";

export async function runFromArgv(argv: readonly string[]): Promise<void> {
  const opts = parseCliOptions(argv);
  await runParsed(opts);
}

export async function main(): Promise<void> {
  const opts = parseCliOptions(Bun.argv);
  await runParsed(opts);
}

async function runParsed(opts: ParsedCli): Promise<void> {
  try {
    validateCliContract(opts);
    await runMain(opts);
  } catch (err) {
    const message =
      err instanceof UsageError ? err.message : err instanceof Error ? err.message : String(err);
    if (opts.report === "json") exitWithJsonError(message);
    exitWithUsage(message);
  }
}

export async function runMain(opts: ParsedCli): Promise<void> {
  let baseline = await readBaselineFile(opts.baselinePath);
  if (opts.seed) await assertBaselineAbsent(opts.baselinePath);
  if (opts.updateBaseline) assertBaselinePresent(baseline);

  const selection = await resolveFileSelection(opts);
  const renamePairs =
    opts.renamesFrom !== undefined ? await readRenamePairs(opts.renamesFrom, "--renames-from") : [];
  if (baseline && renamePairs.length > 0) {
    baseline = await applyRenamesInMemory(baseline, renamePairs);
  }

  if (opts.scan) {
    await runScanMode(opts, selection.targetKeys);
    return;
  }

  const program = buildMultiFileProgram(opts, selection.targetKeys);
  const fiber = Effect.runFork(program);
  registerMutationInterrupt(fiber);

  const exit = await new Promise<Exit.Exit<AggregatedRun, unknown>>((resolve) => {
    fiber.addObserver((value) => resolve(value));
  });

  if (Exit.isFailure(exit)) {
    const { exitCode, message } = fatalOutcome(exit.cause);
    if (message !== null) console.error(message);
    process.exit(exitCode);
    return;
  }

  await finishAfterMutations(
    opts,
    baseline,
    selection.mode === "full",
    exit.value,
    selection.targetKeys,
  );
}

export function buildMultiFileProgram(
  opts: ParsedCli,
  targetKeys: readonly string[],
): Effect.Effect<AggregatedRun, FileError | ScanError | BaselineFailedError | SpawnError> {
  return Effect.gen(function* () {
    const agg = createAggregatedRun();
    if (targetKeys.length === 0) {
      return agg;
    }
    const prepared = yield* prepareMutationRun(opts);
    const cache = yield* Effect.promise(() =>
      loadResultCache(process.cwd(), opts.noCache ? "refresh" : "use"),
    );
    for (const key of targetKeys) {
      yield* mutateOneFile(opts, key, prepared, cache, agg, targetKeys.length === 1);
    }
    return agg;
  });
}

type PreparedRun = {
  readonly baselineDurationMs: number;
  readonly coverage: CoverageIndex | undefined;
};

function mutateOneFile(
  opts: ParsedCli,
  filePath: string,
  prepared: PreparedRun,
  cache: ResultCache,
  agg: AggregatedRun,
  singleTarget: boolean,
): Effect.Effect<void, FileError | ScanError> {
  return Effect.gen(function* () {
    const sites = yield* scanFile(filePath, opts.lines);
    if (sites.length === 0) {
      agg.violationsByFile.set(filePath, 0);
      return;
    }
    const original = yield* readFile(filePath);
    const timeoutMs = computeTimeoutMs(prepared.baselineDurationMs, opts.timeoutFactor);
    if (typeof timeoutMs !== "number") throw new Error("timeout missing");
    const onProgress =
      opts.report === "json" ? () => {} : opts.verbose ? verboseProgress : defaultProgress;
    const results = yield* executeMutations({
      sites,
      filePath,
      originalSource: original,
      testCommand: opts.testCommand,
      timeoutMs,
      onProgress,
      concurrency: opts.concurrency,
      projectRoot: process.cwd(),
      timeoutFactor: opts.timeoutFactor,
      cache,
      ...(prepared.coverage === undefined ? {} : { coverage: prepared.coverage }),
    });
    recordFileResults(agg, filePath, results);
    if (opts.report === "human" && (opts.verbose || singleTarget)) {
      yield* Effect.sync(() => {
        console.log(`\n${formatReport(results)}`);
      });
    }
  });
}

function prepareMutationRun(
  opts: ParsedCli,
): Effect.Effect<PreparedRun, BaselineFailedError | SpawnError> {
  if (!isBunTestCommand(opts.testCommand)) {
    return runBaseline(opts.testCommand).pipe(
      Effect.map((result) => ({ baselineDurationMs: result.durationMs, coverage: undefined })),
    );
  }
  return Effect.tryPromise({
    try: () =>
      collectCoverage({
        projectRoot: process.cwd(),
        command: opts.testCommand,
        concurrency: opts.concurrency,
      }),
    catch: (cause) => liftCoverageError(cause, opts.testCommand),
  }).pipe(Effect.map((coverage) => ({ baselineDurationMs: 0, coverage })));
}

function liftCoverageError(
  cause: unknown,
  command: readonly string[],
): BaselineFailedError | SpawnError {
  if (cause instanceof BaselineFailedError || cause instanceof SpawnError) return cause;
  return new SpawnError({ command, cause });
}

async function finishAfterMutations(
  opts: ParsedCli,
  baseline: BaselineDocument | null,
  isFullScan: boolean,
  agg: AggregatedRun,
  targetKeys: readonly string[],
): Promise<void> {
  const exitCode = await finalizeRun(opts, baseline, isFullScan, agg, targetKeys);
  process.exit(exitCode);
}

export async function finalizeRun(
  opts: ParsedCli,
  baseline: BaselineDocument | null,
  isFullScan: boolean,
  agg: AggregatedRun,
  targetKeys: readonly string[],
): Promise<number> {
  const selectedKeys = new Set(targetKeys);
  const reported = filterReportedViolations(agg.violationsByFile, selectedKeys);
  const toolCode = mutationToolExitCode(agg.allResults);

  if (opts.seed) {
    const seedDoc = buildSeedBaseline(reported);
    await writeBaselineIfChanged(opts.baselinePath, seedDoc);
    const report = buildQualityReport(reported, seedDoc, toolCode);
    const exitCode = toolCode >= 3 ? 3 : 0;
    emitOutput(opts, { ...report, exitCode, ok: exitCode === 0 }, agg);
    return exitCode;
  }

  const report = buildQualityReport(reported, baseline, toolCode);
  const failsBaseline = baselineWouldFail(reported, baseline, selectedKeys);
  if (opts.updateBaseline) {
    if (failsBaseline) {
      emitOutput(opts, { ...report, exitCode: 1, ok: false }, agg);
      return 1;
    }
    if (baseline) {
      const updated = await buildUpdatedBaseline(baseline, reported, selectedKeys, isFullScan);
      await writeBaselineIfChanged(opts.baselinePath, updated);
    }
  }

  emitOutput(opts, report, agg);
  return reportExitCode(report);
}

export async function runScanMode(opts: ParsedCli, targetKeys: readonly string[]): Promise<void> {
  if (targetKeys.length === 0) {
    console.log("No mutation sites found.");
    return;
  }
  let totalSites = 0;
  for (const key of targetKeys) {
    const exit = await Effect.runPromiseExit(scanFile(key, opts.lines));
    if (Exit.isFailure(exit)) {
      const { exitCode, message } = fatalOutcome(exit.cause);
      if (message !== null) console.error(message);
      process.exit(exitCode);
    }
    const sites = exit.value;
    if (typeof totalSites !== "number") throw new Error("site count missing");
    totalSites += sites.length;
    if (targetKeys.length === 1) {
      printScanResults(sites);
    } else if (sites.length !== 0) {
      console.log(`\n${key}:`);
      for (const site of sites) printSite(site);
    }
  }
  if (targetKeys.length > 1) {
    console.log(`\nFound ${totalSites} mutation sites across ${targetKeys.length} files.`);
  }
}

export function filterReportedViolations(
  violations: Map<string, number>,
  selectedKeys: Set<string>,
): Map<string, number> {
  const out = new Map<string, number>();
  for (const key of selectedKeys) {
    out.set(key, violations.get(key) ?? 0);
  }
  return out;
}

export function emitOutput(opts: ParsedCli, report: QualityReport, agg: AggregatedRun): void {
  if (opts.report === "json") {
    process.stdout.write(formatQualityReportJson(report));
    return;
  }
  if (agg.perFileResults.size > 1) {
    for (const [path, results] of agg.perFileResults) {
      if (results.length > 0) {
        console.log(`\n=== ${path} ===\n${formatReport(results)}`);
      }
    }
  }
}

export function registerMutationInterrupt(fiber: Fiber.RuntimeFiber<AggregatedRun, unknown>): void {
  process.on("SIGINT", () => {
    if (fiber.unsafePoll() !== null) return;
    Effect.runFork(Fiber.interrupt(fiber));
  });
}

function printScanResults(sites: readonly MutationSite[]): void {
  console.log(`Found ${sites.length} mutation sites:\n`);
  for (const site of sites) printSite(site);
}

function printSite(site: MutationSite): void {
  console.log(`  ${site.filePath}:${site.line}:${site.column} ${site.description}`);
}

function verboseProgress(current: number, total: number, result: MutationResult): void {
  defaultProgress(current, total, result);
  console.log(`  - ${result.site.originalText}`);
  console.log(`  + ${result.site.mutatedText}`);
  if (result.testOutput) console.log(indentTestOutput(result.testOutput));
  console.log();
}

function defaultProgress(current: number, total: number, result: MutationResult): void {
  const status = result.outcome.status.toUpperCase();
  const loc = `${result.site.filePath}:${result.site.line}`;
  const note = coverageSuffix(result.outcome);
  console.log(`[${current}/${total}] ${status} ${loc} ${result.site.description}${note}`);
}
