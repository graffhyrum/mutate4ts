import type { GateOutcome } from "../gate-plan.ts";
import { notRunText } from "./render.ts";
import type { WritableTarget } from "../reporter.ts";

const FAILURE_OUTPUT_EDGE_LINES = 6;
const FAILURE_OUTPUT_MAX_CHARACTERS = 6_000;

type FailureOutputPolicy = "bounded" | "complete";

export function writeFailures(
  outcome: GateOutcome,
  stream: WritableTarget,
  stdout: { readonly write: (chunk: string) => unknown },
  completeFailureOutputStepIds: ReadonlySet<string>,
) {
  if (outcome.ok) return;

  for (const failure of outcome.failures) {
    stream.write(`vet: step "${failure.label}" failed (exit ${failure.exitCode})\n`);

    const policy: FailureOutputPolicy = completeFailureOutputStepIds.has(failure.id)
      ? "complete"
      : "bounded";

    if (failure.stdout.length > 0)
      writeCapturedOutput(failure.stdout, stdout.write.bind(stdout), policy);

    if (failure.stderr.length > 0)
      writeCapturedOutput(failure.stderr, stream.write.bind(stream), policy);
  }
}

export function writeNotRunSummary(outcome: GateOutcome, stream: WritableTarget) {
  const skipped = outcome.steps.filter((step) => step.status === "skipped").length;
  const cancelled = outcome.steps.filter((step) => step.status === "cancelled").length;

  const parts = [
    ...(skipped > 0 ? [notRunText(skipped, "skipped")] : []),
    ...(cancelled > 0 ? [notRunText(cancelled, "cancelled")] : []),
  ];

  if (parts.length > 0) stream.write(`vet: ${parts.join(", ")}\n`);
}

function writeCapturedOutput(
  output: string,
  write: (chunk: string) => unknown,
  policy: FailureOutputPolicy,
) {
  if (policy === "complete") {
    write(output);

    return;
  }

  const hasTrailingNewline = output.endsWith("\n");
  const lines = output.split(/\r?\n/);

  if (hasTrailingNewline) lines.pop();

  const maxLines = FAILURE_OUTPUT_EDGE_LINES * 2;
  let formattedOutput = output;

  if (lines.length > maxLines) {
    const omitted = lines.length - maxLines;

    const concise = [
      ...lines.slice(0, FAILURE_OUTPUT_EDGE_LINES),
      `… ${omitted} lines omitted …`,
      ...lines.slice(-FAILURE_OUTPUT_EDGE_LINES),
    ].join("\n");

    formattedOutput = `${concise}\n`;
  }

  const characters = Array.from(formattedOutput);

  if (characters.length <= FAILURE_OUTPUT_MAX_CHARACTERS) {
    write(formattedOutput);

    return;
  }

  const edgeCharacters = FAILURE_OUTPUT_MAX_CHARACTERS / 2;
  const omitted = characters.length - FAILURE_OUTPUT_MAX_CHARACTERS;

  write(
    `${characters.slice(0, edgeCharacters).join("")}\n… ${omitted} characters omitted …\n${characters.slice(-edgeCharacters).join("")}\n`,
  );
}
