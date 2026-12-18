import { EXIT_CODES, StepOutcome } from "./step-result.ts";
import {
  GateEvent,
  GateOutcome,
  validateStepGraph,
  type GateOutcomeReason,
  type GateStep,
} from "./gate-plan.ts";
import { FailedStep, StepReport, StepSummary, toFailedStep, toStepReport } from "./step-result.ts";

export type RunGateOptions = {
  readonly signal?: AbortSignal;
  readonly onEvent?: (event: GateEvent) => void;
  readonly nowNs?: () => number;
  readonly observerErrors?: unknown[];
};

type PhaseContext = {
  readonly externalSignal: AbortSignal | undefined;
  readonly nowNs: () => number;
  readonly emit: (event: GateEvent) => void;
  readonly reportsById: Map<string, StepReport>;
  readonly failures: FailedStep[];
};

export function runGate(
  steps: readonly GateStep[],
  options: RunGateOptions = {},
): Promise<GateOutcome> {
  const onEvent = options.onEvent ?? noopEvent;
  const emit = (event: GateEvent): void => {
    try {
      onEvent(event);
    } catch (error) {
      options.observerErrors?.push(error);
    }
  };
  const nowNs = options.nowNs ?? defaultNowNs;
  const validation = validateStepGraph(steps);
  if (!validation.ok) return Promise.resolve(reportInvalidPlan(validation.error ?? "", emit));
  return runValidPlan({ steps, signal: options.signal, nowNs, emit });
}

function reportInvalidPlan(error: string, emit: (event: GateEvent) => void): GateOutcome {
  const outcome = new GateOutcome({
    ok: false,
    exitCode: EXIT_CODES.invalidPlan,
    totalDurationMs: 0,
    steps: [],
    reason: "invalid-plan",
    planError: error,
  });
  emit(GateEvent.finished(outcome));
  return outcome;
}

type ValidPlanInput = {
  readonly steps: readonly GateStep[];
  readonly signal: AbortSignal | undefined;
  readonly nowNs: () => number;
  readonly emit: (event: GateEvent) => void;
};

async function runValidPlan({ steps, signal, nowNs, emit }: ValidPlanInput): Promise<GateOutcome> {
  const gateStartNs = nowNs();
  emit(GateEvent.started(steps.map((step) => new StepSummary(step.id, step.label, step.kind))));
  const ctx: PhaseContext = {
    externalSignal: signal,
    nowNs,
    emit,
    reportsById: new Map(),
    failures: [],
  };

  const prepareSteps = steps.filter((step) => step.kind === "prepare");
  const concurrentSteps = steps.filter((step) => step.kind === "concurrent");
  await runPreparePhase(prepareSteps, ctx);
  if (canRunConcurrentPhase(ctx, signal)) {
    await runConcurrentPhase(concurrentSteps, ctx);
  }
  markUnstartedSkipped(steps, ctx);

  const outcome = new GateOutcome({
    steps: collectOrderedReports(steps, ctx.reportsById),
    failures: ctx.failures,
    ok: !(aborted(ctx, signal) || ctx.failures.length > 0),
    exitCode: stepFailureCode(ctx, signal),
    reason: outcomeReason(ctx, signal),
    totalDurationMs: nsToMs(nowNs() - gateStartNs),
  });
  emit(GateEvent.finished(outcome));
  return outcome;
}

function stepFailureCode(ctx: PhaseContext, signal: AbortSignal | undefined): number {
  if (aborted(ctx, signal)) return EXIT_CODES.aborted;
  return ctx.failures[0]?.exitCode ?? EXIT_CODES.ok;
}

function outcomeReason(
  ctx: PhaseContext,
  signal: AbortSignal | undefined,
): GateOutcomeReason | undefined {
  if (aborted(ctx, signal)) return "aborted";
  return ctx.failures.length > 0 ? "step-failed" : undefined;
}

function aborted(ctx: PhaseContext, signal: AbortSignal | undefined): boolean {
  return (signal?.aborted ?? false) || (ctx.failures.length === 0 && hasCancelledStep(ctx));
}

function canRunConcurrentPhase(ctx: PhaseContext, signal: AbortSignal | undefined): boolean {
  return ctx.failures.length === 0 && !hasCancelledStep(ctx) && !(signal?.aborted ?? false);
}

async function runPreparePhase(steps: readonly GateStep[], ctx: PhaseContext): Promise<void> {
  for (const step of steps) {
    if (ctx.externalSignal?.aborted) break;
    ctx.emit(GateEvent.stepStarted(step));
    const result = await runSingleStep(
      step,
      ctx.externalSignal ?? new AbortController().signal,
      ctx.nowNs,
    );
    recordStepResult(ctx, result);
    if (result.status !== "passed") break;
  }
}

async function runConcurrentPhase(steps: readonly GateStep[], ctx: PhaseContext): Promise<void> {
  if (steps.length === 0) return;
  const phaseController = new AbortController();
  const onExternalAbort = () => phaseController.abort();
  if (ctx.externalSignal?.aborted) {
    phaseController.abort();
  } else {
    ctx.externalSignal?.addEventListener("abort", onExternalAbort, { once: true });
  }

  const completed = new Set<string>();
  const started = new Set<string>();
  const inFlight = new Set<Promise<void>>();
  let stopScheduling = phaseController.signal.aborted;
  const scheduleReady = () => {
    if (stopScheduling || phaseController.signal.aborted) return;
    for (const step of steps) {
      if (started.has(step.id) || !step.after.every((dependency) => completed.has(dependency)))
        continue;
      started.add(step.id);
      ctx.emit(GateEvent.stepStarted(step));
      const task = runSingleStep(step, phaseController.signal, ctx.nowNs)
        .then((result) => {
          recordStepResult(ctx, result);
          if (result.status === "passed") {
            completed.add(step.id);
            scheduleReady();
          } else {
            stopScheduling = true;
            phaseController.abort();
          }
        })
        .finally(() => inFlight.delete(task));
      inFlight.add(task);
    }
  };

  scheduleReady();
  while (inFlight.size > 0) await Promise.allSettled(inFlight);
  ctx.externalSignal?.removeEventListener("abort", onExternalAbort);
}

async function runSingleStep(
  step: GateStep,
  signal: AbortSignal,
  nowNs: () => number,
): Promise<StepReport | FailedStep> {
  const startedAt = nowNs();
  let outcome: StepOutcome;
  try {
    outcome = await step.run(signal);
  } catch (error) {
    outcome = StepOutcome.failed(
      EXIT_CODES.unexpectedError,
      "",
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
  }
  const durationMs = nsToMs(nowNs() - startedAt);
  switch (outcome.kind) {
    case "passed":
    case "cancelled":
      return new StepReport(step.id, step.label, outcome.kind, durationMs);
    case "failed":
      return new FailedStep(step.id, step.label, durationMs, outcome);
  }
}

function recordStepResult(ctx: PhaseContext, result: StepReport | FailedStep): void {
  const report = toStepReport(result);
  ctx.reportsById.set(result.id, report);
  const failure = toFailedStep(result);
  if (failure !== undefined) ctx.failures.push(failure);
  ctx.emit(GateEvent.stepFinished(report));
}

function markUnstartedSkipped(steps: readonly GateStep[], ctx: PhaseContext): void {
  for (const step of steps) {
    if (ctx.reportsById.has(step.id)) continue;
    ctx.reportsById.set(step.id, new StepReport(step.id, step.label, "skipped", 0));
    ctx.emit(GateEvent.stepSkipped(step));
  }
}

function collectOrderedReports(
  steps: readonly GateStep[],
  reportsById: ReadonlyMap<string, StepReport>,
): StepReport[] {
  const reports: StepReport[] = [];
  for (const step of steps) {
    const report = reportsById.get(step.id);
    if (report !== undefined) reports.push(report);
  }
  return reports;
}

function hasCancelledStep(ctx: PhaseContext): boolean {
  return [...ctx.reportsById.values()].some((report) => report.status === "cancelled");
}

function defaultNowNs(): number {
  return Bun.nanoseconds();
}

function nsToMs(ns: number): number {
  return ns <= 0 ? 0 : ns / 1_000_000;
}

function noopEvent(): void {}
