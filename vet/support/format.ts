import type { GateOutcome } from "../outcome.ts";
import type { StepTerminalStatus } from "../status.ts";

export function formatSummaryLine(outcome: GateOutcome, stepCount: number) {
  const passedCount = outcome.steps.filter((step) => step.status === "passed").length;
  const totalCount = outcome.steps.length > 0 ? outcome.steps.length : stepCount;
  const duration = formatDuration(outcome.totalDurationMs);

  if (outcome.ok) return `vet: ${passedCount}/${totalCount} checks passed (${duration})`;

  if (outcome.reason === "aborted")
    return `vet: aborted (${passedCount}/${totalCount} passed, ${duration})`;

  return `vet: ${outcome.failures.length} failed, ${passedCount}/${totalCount} passed (${duration})`;
}

export function statusGlyph(status: StepTerminalStatus) {
  switch (status) {
    case "passed":
      return "✓";
    case "failed":
      return "✗";
    case "cancelled":
      return "⊘";
    case "skipped":
      return "·";
  }
}

export function formatDuration(ms: number) {
  const clamped = Number.isFinite(ms) && ms > 0 ? ms : 0;
  const roundedMs = Math.round(clamped);

  if (roundedMs < 1000) return `${roundedMs}ms`;

  if (clamped < 60_000) return `${(clamped / 1000).toFixed(2)}s`;

  const totalSeconds = Math.floor(clamped / 1000);

  return `${Math.floor(totalSeconds / 60)}m ${String(totalSeconds % 60).padStart(2, "0")}s`;
}

export function nsToMs(ns: number) {
  return ns <= 0 ? 0 : ns / 1_000_000;
}
