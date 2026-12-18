import type { FailedStep, StepReport } from "./step-result.ts";

export type GateOutcomeReason = "step-failed" | "aborted" | "invalid-plan";

export type GateOutcomeInit = {
  readonly ok: boolean;
  readonly exitCode: number;
  readonly totalDurationMs: number;
  readonly steps: readonly StepReport[];
  readonly failures?: readonly FailedStep[];
  readonly reason?: GateOutcomeReason;
  readonly planError?: string;
};

export class GateOutcome {
  readonly #ok: boolean;
  readonly #exitCode: number;
  readonly #totalDurationMs: number;
  readonly #steps: readonly StepReport[];
  readonly #failures: readonly FailedStep[];
  readonly #reason: GateOutcomeReason | undefined;
  readonly #planError: string | undefined;

  constructor(init: GateOutcomeInit) {
    this.#ok = init.ok;
    this.#exitCode = init.exitCode;
    this.#totalDurationMs = init.totalDurationMs;
    this.#steps = init.steps;
    this.#failures = init.failures ?? [];
    this.#reason = init.reason;
    this.#planError = init.planError;
  }

  static passed(steps: readonly StepReport[], totalDurationMs: number) {
    return new GateOutcome({ ok: true, exitCode: 0, totalDurationMs, steps });
  }

  get ok() {
    return this.#ok;
  }

  get exitCode() {
    return this.#exitCode;
  }

  get totalDurationMs() {
    return this.#totalDurationMs;
  }

  get steps() {
    return this.#steps;
  }

  get failures() {
    return this.#failures;
  }

  get reason() {
    return this.#reason;
  }

  get planError() {
    return this.#planError;
  }
}
