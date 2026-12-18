import { StepReport, StepSummary } from "./step-result.ts";
import type { GateOutcome } from "./outcome.ts";

export type GateEventType =
  | "gate:started"
  | "step:started"
  | "step:finished"
  | "step:skipped"
  | "gate:finished";

export class GateEvent {
  readonly #type: GateEventType;
  readonly #steps: readonly StepSummary[] | undefined;
  readonly #summary: StepSummary | undefined;
  readonly #report: StepReport | undefined;
  readonly #outcome: GateOutcome | undefined;

  private constructor(
    type: GateEventType,
    steps: readonly StepSummary[] | undefined,
    summary: StepSummary | undefined,
    report: StepReport | undefined,
    outcome: GateOutcome | undefined,
  ) {
    this.#type = type;
    this.#steps = steps;
    this.#summary = summary;
    this.#report = report;
    this.#outcome = outcome;
  }

  static started(steps: readonly StepSummary[]) {
    return new GateEvent("gate:started", steps, undefined, undefined, undefined);
  }

  static stepStarted(step: StepSummary) {
    return new GateEvent(
      "step:started",
      undefined,
      new StepSummary(step.id, step.label, step.kind),
      undefined,
      undefined,
    );
  }

  static stepFinished(report: StepReport) {
    return new GateEvent("step:finished", undefined, undefined, report, undefined);
  }

  static stepSkipped(step: StepSummary) {
    return new GateEvent(
      "step:skipped",
      undefined,
      new StepSummary(step.id, step.label, step.kind),
      undefined,
      undefined,
    );
  }

  static finished(outcome: GateOutcome) {
    return new GateEvent("gate:finished", undefined, undefined, undefined, outcome);
  }

  get type() {
    return this.#type;
  }

  get steps() {
    return this.#steps;
  }

  get id() {
    return this.#summary?.id;
  }

  get label() {
    return this.#summary?.label;
  }

  get kind() {
    return this.#summary?.kind;
  }

  get report() {
    return this.#report;
  }

  get outcome() {
    return this.#outcome;
  }
}
