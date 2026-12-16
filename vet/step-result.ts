export const EXIT_CODES = {
  ok: 0,
  invalidPlan: 2,
  unexpectedError: 1,
  aborted: 130,
  spawnError: 127,
} as const;

export type InterruptSignal = "SIGINT" | "SIGTERM";

export function signalExitCode(signal: InterruptSignal): number {
  return signal === "SIGINT" ? 130 : 143;
}

export type StepOutcomeKind = "passed" | "failed" | "cancelled";
export type StepTerminalStatus = StepOutcomeKind | "skipped";
export type StepStatus = "pending" | "running" | StepTerminalStatus;
export type StepKind = "prepare" | "concurrent";

export class StepOutcome {
  readonly #kind: StepOutcomeKind;
  readonly #exitCode: number;
  readonly #stdout: string;
  readonly #stderr: string;
  readonly #spawnError: string | undefined;

  private constructor(
    kind: StepOutcomeKind,
    exitCode: number,
    stdout: string,
    stderr: string,
    spawnError: string | undefined,
  ) {
    this.#kind = kind;
    this.#exitCode = exitCode;
    this.#stdout = stdout;
    this.#stderr = stderr;
    this.#spawnError = spawnError;
  }

  static passed(): StepOutcome {
    return new StepOutcome("passed", 0, "", "", undefined);
  }

  static failed(
    exitCode: number,
    stdout: string,
    stderr: string,
    spawnError?: string,
  ): StepOutcome {
    return new StepOutcome("failed", exitCode, stdout, stderr, spawnError);
  }

  static cancelled(stdout = "", stderr = ""): StepOutcome {
    return new StepOutcome("cancelled", 0, stdout, stderr, undefined);
  }

  get kind(): StepOutcomeKind {
    return this.#kind;
  }

  get exitCode(): number {
    return this.#exitCode;
  }

  get stdout(): string {
    return this.#stdout;
  }

  get stderr(): string {
    return this.#stderr;
  }

  get spawnError(): string | undefined {
    return this.#spawnError;
  }
}

export class StepIdentity {
  readonly #id: string;
  readonly #label: string;

  constructor(id: string, label: string) {
    this.#id = id;
    this.#label = label;
  }

  get id(): string {
    return this.#id;
  }

  get label(): string {
    return this.#label;
  }
}

export class StepSummary extends StepIdentity {
  readonly #kind: StepKind;

  constructor(id: string, label: string, kind: StepKind) {
    super(id, label);
    this.#kind = kind;
  }

  get kind(): StepKind {
    return this.#kind;
  }
}

export class StepReport extends StepIdentity {
  readonly #status: StepTerminalStatus;
  readonly #durationMs: number;

  constructor(id: string, label: string, status: StepTerminalStatus, durationMs: number) {
    super(id, label);
    this.#status = status;
    this.#durationMs = durationMs;
  }

  get status(): StepTerminalStatus {
    return this.#status;
  }

  get durationMs(): number {
    return this.#durationMs;
  }
}

export class FailedStep extends StepReport {
  readonly #exitCode: number;
  readonly #stdout: string;
  readonly #stderr: string;
  readonly #spawnError: string | undefined;

  constructor(id: string, label: string, durationMs: number, outcome: StepOutcome) {
    super(id, label, "failed", durationMs);
    this.#exitCode = outcome.exitCode;
    this.#stdout = outcome.stdout;
    this.#stderr = outcome.stderr;
    this.#spawnError = outcome.spawnError;
  }

  get exitCode(): number {
    return this.#exitCode;
  }

  get stdout(): string {
    return this.#stdout;
  }

  get stderr(): string {
    return this.#stderr;
  }

  get spawnError(): string | undefined {
    return this.#spawnError;
  }
}

export class StepRowState extends StepSummary {
  #status: StepStatus;
  #startedAtNs: number | undefined;
  #durationMs: number | undefined;

  constructor(summary: StepSummary) {
    super(summary.id, summary.label, summary.kind);
    this.#status = "pending";
  }

  get status(): StepStatus {
    return this.#status;
  }

  set status(value: StepStatus) {
    this.#status = value;
  }

  get startedAtNs(): number | undefined {
    return this.#startedAtNs;
  }

  set startedAtNs(value: number | undefined) {
    this.#startedAtNs = value;
  }

  get durationMs(): number | undefined {
    return this.#durationMs;
  }

  set durationMs(value: number | undefined) {
    this.#durationMs = value;
  }
}

export function toStepReport(result: StepReport | FailedStep): StepReport {
  return new StepReport(result.id, result.label, result.status, result.durationMs);
}

export function toFailedStep(result: StepReport | FailedStep): FailedStep | undefined {
  return result instanceof FailedStep ? result : undefined;
}
