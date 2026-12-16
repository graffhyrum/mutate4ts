import {
  type FailedStep,
  type StepKind,
  type StepOutcome,
  StepReport,
  StepSummary,
} from "./step-result.ts";

export type StepAction = (signal: AbortSignal) => Promise<StepOutcome>;

export type GateStepInit = {
  readonly id: string;
  readonly label: string;
  readonly kind: StepKind;
  readonly after: readonly string[];
  readonly run: StepAction;
};

export class GateStep extends StepSummary {
  readonly #after: readonly string[];
  readonly #run: StepAction;

  constructor(init: GateStepInit) {
    super(init.id, init.label, init.kind);
    this.#after = init.after;
    this.#run = init.run;
  }

  get after(): readonly string[] {
    return this.#after;
  }

  get run(): StepAction {
    return this.#run;
  }
}

export class PlanValidation {
  readonly #ok: boolean;
  readonly #error: string | undefined;

  private constructor(ok: boolean, error: string | undefined) {
    this.#ok = ok;
    this.#error = error;
  }

  static valid(): PlanValidation {
    return new PlanValidation(true, undefined);
  }

  static invalid(error: string): PlanValidation {
    return new PlanValidation(false, error);
  }

  get ok(): boolean {
    return this.#ok;
  }

  get error(): string | undefined {
    return this.#error;
  }
}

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

  static passed(steps: readonly StepReport[], totalDurationMs: number): GateOutcome {
    return new GateOutcome({ ok: true, exitCode: 0, totalDurationMs, steps });
  }

  get ok(): boolean {
    return this.#ok;
  }

  get exitCode(): number {
    return this.#exitCode;
  }

  get totalDurationMs(): number {
    return this.#totalDurationMs;
  }

  get steps(): readonly StepReport[] {
    return this.#steps;
  }

  get failures(): readonly FailedStep[] {
    return this.#failures;
  }

  get reason(): GateOutcomeReason | undefined {
    return this.#reason;
  }

  get planError(): string | undefined {
    return this.#planError;
  }
}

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

  static started(steps: readonly StepSummary[]): GateEvent {
    return new GateEvent("gate:started", steps, undefined, undefined, undefined);
  }

  static stepStarted(step: StepSummary): GateEvent {
    return new GateEvent(
      "step:started",
      undefined,
      new StepSummary(step.id, step.label, step.kind),
      undefined,
      undefined,
    );
  }

  static stepFinished(report: StepReport): GateEvent {
    return new GateEvent("step:finished", undefined, undefined, report, undefined);
  }

  static stepSkipped(id: string, label: string): GateEvent {
    return new GateEvent(
      "step:skipped",
      undefined,
      new StepSummary(id, label, "concurrent"),
      undefined,
      undefined,
    );
  }

  static finished(outcome: GateOutcome): GateEvent {
    return new GateEvent("gate:finished", undefined, undefined, undefined, outcome);
  }

  get type(): GateEventType {
    return this.#type;
  }

  get steps(): readonly StepSummary[] | undefined {
    return this.#steps;
  }

  get id(): string | undefined {
    return this.#summary?.id;
  }

  get label(): string | undefined {
    return this.#summary?.label;
  }

  get kind(): StepKind | undefined {
    return this.#summary?.kind;
  }

  get report(): StepReport | undefined {
    return this.#report;
  }

  get outcome(): GateOutcome | undefined {
    return this.#outcome;
  }
}

export function validateStepGraph(steps: readonly GateStep[]): PlanValidation {
  const seenIds = new Set<string>();
  const concurrentIds = new Set<string>();
  const concurrentSteps: GateStep[] = [];

  for (const step of steps) {
    if (step.id.length === 0) return PlanValidation.invalid("step id must not be empty");
    if (seenIds.has(step.id)) return PlanValidation.invalid(`duplicate step id "${step.id}"`);
    seenIds.add(step.id);
    if (step.kind === "concurrent") {
      concurrentIds.add(step.id);
      concurrentSteps.push(step);
    }
  }

  for (const step of concurrentSteps) {
    for (const dependency of step.after) {
      if (dependency === step.id)
        return PlanValidation.invalid(`step "${step.id}" cannot depend on itself`);
      if (!concurrentIds.has(dependency))
        return PlanValidation.invalid(
          `concurrent step "${step.id}" depends on unknown or non-concurrent step "${dependency}"`,
        );
    }
  }

  return hasDependencyCycle(concurrentSteps)
    ? PlanValidation.invalid("cycle detected in step dependencies")
    : PlanValidation.valid();
}

function hasDependencyCycle(steps: readonly GateStep[]): boolean {
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const step of steps) {
    const dependencies = new Set(step.after);
    inDegree.set(step.id, dependencies.size);
    for (const dependency of dependencies) {
      const list = dependents.get(dependency) ?? [];
      list.push(step.id);
      dependents.set(dependency, list);
    }
  }

  const queue = [...inDegree].filter(([, degree]) => degree === 0).map(([id]) => id);
  let visited = 0;
  for (let head = 0; head < queue.length; head += 1) {
    const current = queue[head];
    if (current === undefined) continue;
    visited += 1;
    for (const dependent of dependents.get(current) ?? []) {
      const nextDegree = (inDegree.get(dependent) ?? 0) - 1;
      inDegree.set(dependent, nextDegree);
      if (nextDegree === 0) queue.push(dependent);
    }
  }
  return visited !== steps.length;
}
