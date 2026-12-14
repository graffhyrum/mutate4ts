import { Data, Effect } from "effect";
import { causeMessage } from "./cause-message.ts";
import { runTestCommand } from "../run/runner.ts";

export class BaselineResult {
  readonly #durationMs: number;

  constructor(durationMs: number) {
    this.#durationMs = durationMs;
  }

  get durationMs(): number {
    return this.#durationMs;
  }
}

class BaselineFailedError extends Data.TaggedError("BaselineFailedError")<{
  exitCode: number;
}> {}

class SpawnError extends Data.TaggedError("SpawnError")<{
  command: readonly string[];
  cause: unknown;
}> {
  get message(): string {
    return `could not run ${this.command.join(" ")}: ${causeMessage(this.cause)}`;
  }
}

function runBaseline(
  testCommand: readonly string[],
  timeoutMs = 120_000,
): Effect.Effect<BaselineResult, BaselineFailedError | SpawnError> {
  const start = performance.now();
  return Effect.try({
    try: () => runTestCommand(testCommand, timeoutMs),
    catch: (cause) => new SpawnError({ command: testCommand, cause }),
  }).pipe(
    Effect.flatMap((result) =>
      result.exitCode !== 0
        ? Effect.fail(new BaselineFailedError({ exitCode: result.exitCode }))
        : Effect.succeed(new BaselineResult(performance.now() - start)),
    ),
  );
}

export { runBaseline, BaselineFailedError, SpawnError };
