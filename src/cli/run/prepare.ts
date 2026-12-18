import { Effect } from "effect";
import type { ParsedCli } from "../options.ts";
import { BaselineFailedError, runBaseline, SpawnError } from "../../engine/io/baseline.ts";
import type { MemoryGate } from "../../engine/speed/budget/budget.ts";
import { collectCoverage, isBunTestCommand } from "../../engine/speed/coverage-index/collect.ts";
import type { CoverageIndex } from "../../engine/speed/coverage-index/index.ts";

export type PreparedRun = readonly [
  baselineDurationMs: number,
  coverage: CoverageIndex | undefined,
];

export function prepareMutationRun(
  opts: ParsedCli,
  gate?: MemoryGate,
): Effect.Effect<PreparedRun, BaselineFailedError | SpawnError> {
  if (!isBunTestCommand(opts.testCommand)) {
    return runBaseline(opts.testCommand).pipe(
      Effect.map((result): PreparedRun => [result.durationMs, undefined]),
    );
  }
  return Effect.tryPromise({
    try: () =>
      collectCoverage({
        projectRoot: process.cwd(),
        command: opts.testCommand,
        concurrency: opts.concurrency,
        noCache: opts.noCache,
        ...(gate === undefined ? {} : { gate }),
      }),
    catch: (cause) => liftCoverageError(cause, opts.testCommand),
  }).pipe(Effect.map((coverage): PreparedRun => [0, coverage]));
}

function liftCoverageError(
  cause: unknown,
  command: readonly string[],
): BaselineFailedError | SpawnError {
  if (cause instanceof BaselineFailedError || cause instanceof SpawnError) return cause;
  return new SpawnError({ command, cause });
}
