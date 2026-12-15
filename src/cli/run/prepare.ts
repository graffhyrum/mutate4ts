import { Effect } from "effect";
import type { ParsedCli } from "../options.ts";
import { BaselineFailedError, runBaseline, SpawnError } from "../../engine/io/baseline.ts";
import {
  collectCoverage,
  isBunTestCommand,
  type CoverageIndex,
} from "../../engine/speed/coverage.ts";

export type PreparedRun = readonly [
  baselineDurationMs: number,
  coverage: CoverageIndex | undefined,
];

export function prepareMutationRun(
  opts: ParsedCli,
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
