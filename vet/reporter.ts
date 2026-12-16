import type { GateEvent, GateOutcome } from "./gate-plan.ts";
import { StepRowState, type StepSummary } from "./step-result.ts";
import { writeFailures, writeNotRunSummary } from "./support/failures.ts";
import { formatSummaryLine, formatTtyFrame, statusGlyph } from "./support/render.ts";

const CURSOR_HIDE = "\x1b[?25l";
const CURSOR_SHOW = "\x1b[?25h";

export type ReporterMode = "quiet" | "tty" | "stream";

export type WritableTarget = {
  write(chunk: string): unknown;
  readonly isTTY?: boolean;
  readonly columns?: number;
  readonly rows?: number;
};

export type ReporterOptions = {
  readonly mode?: ReporterMode | "auto";
  readonly completeFailureOutputStepIds?: readonly string[];
  readonly stream?: WritableTarget;
  readonly stdout?: { readonly write: (chunk: string) => unknown };
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly nowNs?: () => number;
  readonly tickIntervalMs?: number;
};

type ReporterState = {
  readonly options: ReporterOptions;
  readonly stream: WritableTarget;
  readonly stdout: { readonly write: (chunk: string) => unknown };
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly completeFailureOutputStepIds: ReadonlySet<string>;
  readonly nowNs: () => number;
  readonly useColor: boolean;
  mode: ReporterMode;
  gateStartedAtNs: number;
  rows: StepRowState[];
  rowsById: Map<string, StepRowState>;
  renderedLineCount: number;
  spinnerIndex: number;
  cursorHidden: boolean;
  disposed: boolean;
  ticker?: ReturnType<typeof setInterval>;
};

export class Reporter {
  readonly #state: ReporterState;

  constructor(options: ReporterOptions = {}) {
    this.#state = createState(options);
  }

  onEvent(event: GateEvent): void {
    if (!this.#state.disposed) handleEvent(this.#state, event);
  }

  dispose(): void {
    disposeReporter(this.#state);
  }
}

function createState(options: ReporterOptions): ReporterState {
  const stream = options.stream ?? process.stderr;
  const stdout = options.stdout ?? process.stdout;
  const env = options.env ?? process.env;
  const nowNs = options.nowNs ?? defaultNowNs;
  return {
    options,
    stream,
    stdout,
    env,
    completeFailureOutputStepIds: new Set(options.completeFailureOutputStepIds ?? []),
    nowNs,
    useColor: !(env.NO_COLOR !== undefined && env.NO_COLOR !== ""),
    mode: options.mode !== undefined && options.mode !== "auto" ? options.mode : "quiet",
    gateStartedAtNs: nowNs(),
    rows: [],
    rowsById: new Map(),
    renderedLineCount: 0,
    spinnerIndex: 0,
    cursorHidden: false,
    disposed: false,
  };
}

function handleEvent(state: ReporterState, event: GateEvent): void {
  switch (event.type) {
    case "gate:started":
      startGate(state, event.steps ?? []);
      return;
    case "step:started":
      handleStepStarted(state, event);
      return;
    case "step:finished":
      handleStepFinished(state, event);
      return;
    case "step:skipped":
      handleStepSkipped(state, event);
      return;
    case "gate:finished":
      finishGate(state, event.outcome);
      return;
    default:
      return event.type satisfies never;
  }
}

function startGate(state: ReporterState, steps: readonly StepSummary[]): void {
  state.mode = resolveDisplayMode({
    requested: state.options.mode,
    stream: state.stream,
    env: state.env,
    stepCount: steps.length,
  });
  state.gateStartedAtNs = state.nowNs();
  state.rows = steps.map((step) => new StepRowState(step));
  state.rowsById = new Map(state.rows.map((row) => [row.id, row]));
  if (state.mode === "tty") startTty(state);
  else if (state.mode === "stream") state.stream.write(`vet: running ${steps.length} checks\n`);
}

function startTty(state: ReporterState): void {
  state.stream.write(CURSOR_HIDE);
  state.cursorHidden = true;
  renderTty(state);
  state.ticker = setInterval(() => {
    state.spinnerIndex = (state.spinnerIndex + 1) % 10;
    renderTty(state);
  }, state.options.tickIntervalMs ?? 100);
}

function handleStepStarted(state: ReporterState, event: GateEvent): void {
  const row = event.id === undefined ? undefined : state.rowsById.get(event.id);
  if (row !== undefined) {
    row.status = "running";
    row.startedAtNs = state.nowNs();
  }
  if (state.mode === "tty") renderTty(state);
  else if (state.mode === "stream" && event.kind === "prepare")
    state.stream.write(`▸ ${event.label ?? ""}...\n`);
}

function handleStepFinished(state: ReporterState, event: GateEvent): void {
  const report = event.report;
  const row = report === undefined ? undefined : state.rowsById.get(report.id);
  if (row !== undefined && report !== undefined) {
    row.status = report.status;
    row.durationMs = report.durationMs;
  }
  if (report === undefined || report.status === "cancelled") return;
  if (state.mode === "tty") renderTty(state);
  else if (state.mode === "stream")
    state.stream.write(
      `${statusGlyph(report.status)} ${report.label} (${formatDuration(report.durationMs)})\n`,
    );
}

function handleStepSkipped(state: ReporterState, event: GateEvent): void {
  const row = event.id === undefined ? undefined : state.rowsById.get(event.id);
  if (row !== undefined) {
    row.status = "skipped";
    row.durationMs = 0;
  }
}

function finishGate(state: ReporterState, outcome: GateOutcome | undefined): void {
  if (outcome === undefined) return;
  stopTicker(state);
  if (!outcome.ok && outcome.reason === "invalid-plan") {
    restoreCursor(state);
    state.stream.write(`vet: invalid plan: ${outcome.planError ?? ""}\n`);
    return;
  }
  const summary = formatSummaryLine(outcome, state.rows.length);
  if (state.mode === "tty") {
    renderTty(state, summary);
    restoreCursor(state);
    writeFailures(outcome, state.stream, state.stdout, state.completeFailureOutputStepIds);
  } else if (state.mode === "stream") {
    state.stream.write(`${summary}\n`);
    writeNotRunSummary(outcome, state.stream);
    writeFailures(outcome, state.stream, state.stdout, state.completeFailureOutputStepIds);
  } else if (!outcome.ok) {
    writeNotRunSummary(outcome, state.stream);
    writeFailures(outcome, state.stream, state.stdout, state.completeFailureOutputStepIds);
  }
}

function renderTty(state: ReporterState, summary?: string): void {
  const frame = formatTtyFrame({
    rows: state.rows,
    gateStartedAtNs: state.gateStartedAtNs,
    currentNs: state.nowNs(),
    spinnerIndex: state.spinnerIndex,
    maxWidth: Math.max(20, (state.stream.columns ?? 80) - 1),
    useColor: state.useColor,
    renderedLineCount: state.renderedLineCount,
    summary,
  });
  state.stream.write(frame.output);
  state.renderedLineCount = frame.lineCount;
}

function disposeReporter(state: ReporterState): void {
  if (state.disposed) return;
  state.disposed = true;
  stopTicker(state);
  restoreCursor(state);
}

function stopTicker(state: ReporterState): void {
  if (state.ticker === undefined) return;
  clearInterval(state.ticker);
  state.ticker = undefined;
}

function restoreCursor(state: ReporterState): void {
  if (!state.cursorHidden) return;
  state.stream.write(CURSOR_SHOW);
  state.cursorHidden = false;
}

function resolveDisplayMode(input: {
  readonly requested: ReporterOptions["mode"];
  readonly stream: WritableTarget;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stepCount: number;
}): ReporterMode {
  if (input.requested !== undefined && input.requested !== "auto") return input.requested;
  if (input.stream.isTTY !== true || Boolean(input.env.CI) || input.env.TERM === "dumb")
    return "stream";
  if (input.stream.rows !== undefined && input.stream.rows < input.stepCount + 3) return "stream";
  return "tty";
}

function formatDuration(ms: number): string {
  const clamped = Number.isFinite(ms) && ms > 0 ? ms : 0;
  const roundedMs = Math.round(clamped);
  if (roundedMs < 1000) return `${roundedMs}ms`;
  if (clamped < 60_000) return `${(clamped / 1000).toFixed(2)}s`;
  const totalSeconds = Math.floor(clamped / 1000);
  return `${Math.floor(totalSeconds / 60)}m ${String(totalSeconds % 60).padStart(2, "0")}s`;
}

function defaultNowNs(): number {
  return Bun.nanoseconds();
}
