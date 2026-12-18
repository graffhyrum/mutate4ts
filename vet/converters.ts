import { FailedStep, StepReport } from "./step-result.ts";

export function toStepReport(result: StepReport | FailedStep) {
  return new StepReport(result.id, result.label, result.status, result.durationMs);
}

export function toFailedStep(result: StepReport | FailedStep) {
  return result instanceof FailedStep ? result : undefined;
}
