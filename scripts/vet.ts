import { capture, stream, type Capture } from "./capture.ts";

type Step = {
  readonly label: string;
  readonly argv: readonly string[];
  readonly live?: boolean;
};

// Exact 10-step order. Every step runs; none are skipped.
const steps: readonly Step[] = [
  { label: "fmt", argv: ["bun", "run", "fmt"] },
  { label: "audit", argv: ["bun", "audit"] },
  { label: "typecheck", argv: ["bun", "run", "typecheck"] },
  { label: "lint", argv: ["bun", "run", "lint"] },
  { label: "test:coverage", argv: ["bun", "run", "test:coverage"] },
  { label: "stepdown", argv: ["bun", "run", "stepdown"] },
  { label: "rule-validator", argv: ["bun", "run", "rule-validator"] },
  { label: "crap4ts", argv: ["bun", "run", "crap4ts"] },
  { label: "deslop", argv: ["bun", "run", "deslop"] },
  { label: "mutate4ts", argv: ["bun", "run", "self-gate"], live: true },
];

await runGate(steps);

async function runGate(gateSteps: readonly Step[]): Promise<void> {
  for (const step of gateSteps) {
    process.stderr.write(`vet: ${step.label}\n`);
    const ok = await runStep(step);
    if (!ok) return;
    process.stderr.write(`vet: ${step.label} ok\n`);
  }
}

async function runStep(step: Step): Promise<boolean> {
  if (step.live === true) return runLive(step);
  const result = await capture(step.argv);
  if (result.exitCode === 0) return true;
  reportFailure(step.label, result);
  process.exitCode = result.exitCode;
  return false;
}

async function runLive(step: Step): Promise<boolean> {
  const exitCode = await stream(step.argv, { live: true });
  if (exitCode === 0) return true;
  process.stderr.write(`vet: step "${step.label}" failed (exit ${exitCode})\n`);
  process.exitCode = exitCode;
  return false;
}

function reportFailure(label: string, result: Capture): void {
  process.stderr.write(`vet: step "${label}" failed (exit ${result.exitCode})\n`);
  if (result.stdout.length > 0) process.stdout.write(result.stdout);
  if (result.stderr.length > 0) process.stderr.write(result.stderr);
}
