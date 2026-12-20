import { Cause } from "effect";
import type { MutationOutcome, MutationResult } from "./result.ts";
import { RestoreError } from "../io/file-ops.ts";
import { describeFailure } from "../io/describe-failure.ts";

type ExitCode = 0 | 1 | 2 | 3 | 4;

function exitCodeFor(results: readonly MutationResult[]) {
  return results.map((r) => OUTCOME_EXIT_CODE[r.outcome.status]).reduce(higher, 0);
}

type FatalOutcome = { readonly exitCode: ExitCode | 130; readonly message: string | null };

function fatalOutcome(cause: Cause.Cause<unknown>) {
  const restoreError = findRestoreError(cause);

  if (restoreError)
    return {
      exitCode: 4,
      message: `Error: ${describeFailure(restoreError)}`,
    } satisfies FatalOutcome;

  if (Cause.hasInterrupts(cause)) return { exitCode: 130, message: null } satisfies FatalOutcome;

  return {
    exitCode: 2,
    message: `Error: ${describeFailure(Cause.squash(cause))}`,
  } satisfies FatalOutcome;
}

function findRestoreError(cause: Cause.Cause<unknown>) {
  for (const reason of cause.reasons) {
    const error = reasonError(reason);

    if (isRestoreError(error)) return error;
  }

  return undefined;
}

function reasonError(reason: Cause.Reason<unknown>) {
  if (Cause.isFailReason(reason)) return reason.error;

  if (Cause.isDieReason(reason)) return reason.defect;

  return undefined;
}

function isRestoreError(e: unknown): e is RestoreError {
  return e instanceof RestoreError;
}

function higher(a: ExitCode, b: ExitCode) {
  return b > a ? b : a;
}

const OUTCOME_EXIT_CODE: Record<MutationOutcome["status"], ExitCode> = {
  killed: 0,
  survived: 1,
  timeout: 0,
  error: 3,
};

export function fatalExitCode(outcome: FatalOutcome) {
  return outcome.exitCode;
}

export function fatalMessage(outcome: FatalOutcome) {
  return outcome.message;
}

export { exitCodeFor, exitCodeFor as mutationToolExitCode, fatalOutcome };

export type { FatalOutcome };
