import { Effect } from "effect";
import type { ParsedCli } from "../../options/options.ts";
import { BaselineFailedError, runBaseline, SpawnError } from "../../../engine/io/baseline.ts";
import type { MemoryGate } from "../../../engine/speed/budget/budget.ts";
import { isBunTestCommand } from "../../../engine/speed/bun-args.ts";
import { collectCoverage } from "../../../engine/speed/coverage-index/collect.ts";
import type { CoverageIndex } from "../../../engine/speed/coverage-index/index/index.ts";

export type PreparedRun = readonly [
  baselineDurationMs: number,
  coverage: CoverageIndex | undefined,
];

export function prepareMutationRun(opts: ParsedCli, gate?: MemoryGate) {
  if (!isBunTestCommand(opts.testCommand)) {
    const baselineRun: Effect.Effect<PreparedRun, BaselineFailedError | SpawnError> = runBaseline(
      opts.testCommand,
    ).pipe(Effect.map((result) => [result.durationMs, undefined] satisfies PreparedRun));

    return baselineRun;
  }

  const coverageRun: Effect.Effect<PreparedRun, BaselineFailedError | SpawnError> =
    Effect.tryPromise({
      try: () =>
        collectCoverage({
          projectRoot: process.cwd(),
          command: opts.testCommand,
          concurrency: opts.concurrency,
          noCache: opts.noCache,
          ...(gate === undefined ? {} : { gate }),
        }),
      catch: (cause) => liftCoverageError(cause, opts.testCommand),
    }).pipe(Effect.map((coverage) => [0, coverage] satisfies PreparedRun));

  return coverageRun;
}

function liftCoverageError(cause: unknown, command: readonly string[]) {
  if (cause instanceof BaselineFailedError || cause instanceof SpawnError) return cause;

  return new SpawnError({ command, cause });
}
