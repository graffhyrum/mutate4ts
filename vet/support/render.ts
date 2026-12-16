import type { GateOutcome } from "../gate-plan.ts";
import type { StepRowState, StepStatus, StepTerminalStatus } from "../step-result.ts";

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const ANSI_RESET = "\x1b[0m";
const ANSI_GREEN = "\x1b[32m";
const ANSI_RED = "\x1b[31m";
const ANSI_YELLOW = "\x1b[33m";
const ANSI_CYAN = "\x1b[36m";
const ANSI_DIM = "\x1b[90m";

export class TtyFrame {
  readonly #output: string;
  readonly #lineCount: number;

  constructor(output: string, lineCount: number) {
    this.#output = output;
    this.#lineCount = lineCount;
  }

  get output(): string {
    return this.#output;
  }

  get lineCount(): number {
    return this.#lineCount;
  }
}

export function formatTtyFrame(input: {
  readonly rows: readonly StepRowState[];
  readonly gateStartedAtNs: number;
  readonly currentNs: number;
  readonly spinnerIndex: number;
  readonly maxWidth: number;
  readonly useColor: boolean;
  readonly renderedLineCount: number;
  readonly summary?: string;
}): TtyFrame {
  const header =
    input.summary ?? formatLiveHeader(input.rows, nsToMs(input.currentNs - input.gateStartedAtNs));
  const lines = [clampText(header, input.maxWidth)];
  const summary = summarizeRows(input.rows, input.summary !== undefined);
  for (const row of summary.rows) {
    const glyph = rowGlyph(row.status, input.spinnerIndex);
    const detail = rowDetail(row, input.currentNs);
    const line = clampText(`${glyph} ${row.label}  ${detail}`, input.maxWidth);
    lines.push(input.useColor ? `${colorForStatus(row.status)}${line}${ANSI_RESET}` : line);
  }
  if (summary.skipped > 0) lines.push(`· ${notRunText(summary.skipped, "skipped")}`);
  if (summary.cancelled > 0) lines.push(`⊘ ${notRunText(summary.cancelled, "cancelled")}`);
  const moveUp = input.renderedLineCount > 0 ? `\x1b[${input.renderedLineCount}A` : "";
  const clearRemainder = input.renderedLineCount > lines.length ? "\x1b[J" : "";
  return new TtyFrame(
    `${moveUp}${lines.map((line) => `\x1b[2K${line}\n`).join("")}${clearRemainder}`,
    lines.length,
  );
}

export function summarizeRows(
  rows: readonly StepRowState[],
  final: boolean,
): {
  readonly rows: readonly StepRowState[];
  readonly skipped: number;
  readonly cancelled: number;
} {
  if (!final) return { rows, skipped: 0, cancelled: 0 };
  return {
    rows: rows.filter((row) => row.status !== "skipped" && row.status !== "cancelled"),
    skipped: rows.filter((row) => row.status === "skipped").length,
    cancelled: rows.filter((row) => row.status === "cancelled").length,
  };
}

export function notRunText(count: number, status: "cancelled" | "skipped"): string {
  return `${count} check${count === 1 ? "" : "s"} ${status}`;
}

export function formatSummaryLine(outcome: GateOutcome, stepCount: number): string {
  const passedCount = outcome.steps.filter((step) => step.status === "passed").length;
  const totalCount = outcome.steps.length > 0 ? outcome.steps.length : stepCount;
  const duration = formatDuration(outcome.totalDurationMs);
  if (outcome.ok) return `vet: ${passedCount}/${totalCount} checks passed (${duration})`;
  if (outcome.reason === "aborted")
    return `vet: aborted (${passedCount}/${totalCount} passed, ${duration})`;
  return `vet: ${outcome.failures.length} failed, ${passedCount}/${totalCount} passed (${duration})`;
}

function formatLiveHeader(rows: readonly StepRowState[], elapsedMs: number): string {
  const doneCount = rows.filter(
    (row) => row.status !== "pending" && row.status !== "running",
  ).length;
  return `vet: ${doneCount}/${rows.length} checks (${formatDuration(elapsedMs)})`;
}

function rowGlyph(status: StepStatus, spinnerIndex: number): string {
  if (status === "running") return SPINNER_FRAMES[spinnerIndex] ?? "▸";
  if (status === "pending") return "·";
  return statusGlyph(status);
}

function rowDetail(row: StepRowState, currentNs: number): string {
  if (row.status === "pending") return "pending";
  if (row.status === "skipped") return "skipped";
  if (row.status === "running")
    return formatDuration(nsToMs(currentNs - (row.startedAtNs ?? currentNs)));
  return formatDuration(row.durationMs ?? 0);
}

export function statusGlyph(status: StepTerminalStatus): string {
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

export function formatDuration(ms: number): string {
  const clamped = Number.isFinite(ms) && ms > 0 ? ms : 0;
  const roundedMs = Math.round(clamped);
  if (roundedMs < 1000) return `${roundedMs}ms`;
  if (clamped < 60_000) return `${(clamped / 1000).toFixed(2)}s`;
  const totalSeconds = Math.floor(clamped / 1000);
  return `${Math.floor(totalSeconds / 60)}m ${String(totalSeconds % 60).padStart(2, "0")}s`;
}

export function nsToMs(ns: number): number {
  return ns <= 0 ? 0 : ns / 1_000_000;
}

function colorForStatus(status: StepStatus): string {
  switch (status) {
    case "passed":
      return ANSI_GREEN;
    case "failed":
      return ANSI_RED;
    case "cancelled":
      return ANSI_YELLOW;
    case "running":
      return ANSI_CYAN;
    case "pending":
    case "skipped":
      return ANSI_DIM;
  }
}

function clampText(text: string, maxWidth: number): string {
  if (text.length <= maxWidth) return text;
  return maxWidth <= 3 ? text.slice(0, maxWidth) : `${text.slice(0, maxWidth - 3)}...`;
}
