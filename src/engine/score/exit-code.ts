import { Cause } from "effect";
import type { MutationOutcome, MutationResult } from "../run/execute.ts";
import { RestoreError } from "../io/file-ops.ts";
import { describeFailure } from "../io/describe-failure.ts";

type ExitCode = 0 | 1 | 2 | 3 | 4;

function exitCodeFor(results: readonly MutationResult[]): ExitCode {
  return results.map((r) => OUTCOME_EXIT_CODE[r.outcome.status]).reduce(higher, 0);
}

type FatalOutcome = { readonly exitCode: ExitCode | 130; readonly message: string | null };

function fatalOutcome(cause: Cause.Cause<unknown>): FatalOutcome {
  const restoreError = findRestoreError(cause);
  if (restoreError) return { exitCode: 4, message: `Error: ${describeFailure(restoreError)}` };
  if (Cause.isInterrupted(cause)) return { exitCode: 130, message: null };
  return { exitCode: 2, message: `Error: ${describeFailure(Cause.squash(cause))}` };
}

function findRestoreError(cause: Cause.Cause<unknown>): RestoreError | undefined {
  return [...Cause.defects(cause), ...Cause.failures(cause)].find(
    (e): e is RestoreError => e instanceof RestoreError,
  );
}

function higher(a: ExitCode, b: ExitCode): ExitCode {
  return b > a ? b : a;
}

const OUTCOME_EXIT_CODE: Record<MutationOutcome["status"], ExitCode> = {
  killed: 0,
  survived: 1,
  timeout: 0,
  error: 3,
};

export function fatalExitCode(outcome: FatalOutcome): number {
  return outcome.exitCode;
}

export function fatalMessage(outcome: FatalOutcome): string | null {
  return outcome.message;
}

export { exitCodeFor, fatalOutcome };
export type { FatalOutcome };
