export type StepOutcomeKind = "passed" | "failed" | "cancelled";

export type StepTerminalStatus = StepOutcomeKind | "skipped";

export type StepStatus = "pending" | "running" | StepTerminalStatus;

export type StepKind = "prepare" | "concurrent";
