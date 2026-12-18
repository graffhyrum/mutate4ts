import { StepSummary, type StepKind, type StepOutcome } from "./step-result.ts";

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

  get after() {
    return this.#after;
  }

  get run() {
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

  static valid() {
    return new PlanValidation(true, undefined);
  }

  static invalid(error: string) {
    return new PlanValidation(false, error);
  }

  get ok() {
    return this.#ok;
  }

  get error() {
    return this.#error;
  }
}

export function validateStepGraph(steps: readonly GateStep[]) {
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

function hasDependencyCycle(steps: readonly GateStep[]) {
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
