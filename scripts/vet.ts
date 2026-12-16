import { runCommandStep } from "../vet/command-step.ts";
import { GateStep } from "../vet/gate-plan.ts";
import { runGate } from "../vet/gate-runner.ts";
import { Reporter } from "../vet/reporter.ts";
import { attachOsSignals, ttySize } from "../vet/support/signals.ts";
import type { FailedStep, StepOutcome } from "../vet/step-result.ts";

const HELP = `Usage: bun run vet [--quiet]

Run the quality gates, overlapping independent checks.

      --quiet   Print output only from a gate that fails
  -h, --help    Show this help
`;

export const VET_ACTIVE_ENV = "VET_ACTIVE_STEP";
const BUN_BUILTINS = new Set(["run", "test", "check", "x", "audit", "build", "fmt"]);

export type VetStep = {
  readonly id: string;
  readonly label: string;
  readonly argv: readonly string[];
  readonly phase: "prepare" | "concurrent";
  readonly after: readonly string[];
  readonly rule: string;
  readonly fix: string;
};

export type StepRun = (
  id: string,
  argv: readonly string[],
  signal: AbortSignal,
) => Promise<StepOutcome>;

// fmt formats sources, so it runs first. The self-gate mutates sources in
// place, so it runs last. crap4ts reads the lcov written by test:coverage.
const steps: readonly VetStep[] = [
  {
    id: "fmt",
    label: "fmt",
    argv: ["bun", "run", "fmt"],
    phase: "prepare",
    after: [],
    rule: "Source files are formatted with bun fmt.",
    fix: "Run bun run fmt to format the reported files.",
  },
  {
    id: "audit",
    label: "audit",
    argv: ["bun", "audit"],
    phase: "concurrent",
    after: [],
    rule: "Installed packages have no known advisories.",
    fix: "Upgrade the flagged dependencies, then rerun bun audit.",
  },
  {
    id: "typecheck",
    label: "typecheck",
    argv: ["bun", "run", "typecheck"],
    phase: "concurrent",
    after: [],
    rule: "TypeScript reports no errors.",
    fix: "Correct the reported type errors.",
  },
  {
    id: "lint",
    label: "lint",
    argv: ["bun", "run", "lint"],
    phase: "concurrent",
    after: [],
    rule: "Type-aware oxlint checks pass.",
    fix: "Fix the reported lint errors, or use bun run lint:fix for safe autofixes.",
  },
  {
    id: "test:coverage",
    label: "test:coverage",
    argv: ["bun", "run", "test:coverage"],
    phase: "concurrent",
    after: [],
    rule: "All tests pass and function and line coverage are at least 95%.",
    fix: "Fix failing tests or add tests for the uncovered code.",
  },
  {
    id: "stepdown",
    label: "stepdown",
    argv: ["bun", "run", "stepdown"],
    phase: "concurrent",
    after: [],
    rule: "Source declarations follow the stepdown rule.",
    fix: "Reorder declarations so callees appear below callers.",
  },
  {
    id: "rule-validator",
    label: "rule-validator",
    argv: ["bun", "run", "rule-validator"],
    phase: "concurrent",
    after: [],
    rule: "Personal source rules pass.",
    fix: "Correct the rule violation named in the output.",
  },
  {
    id: "crap4ts",
    label: "crap4ts",
    argv: ["bun", "run", "crap4ts"],
    phase: "concurrent",
    after: ["test:coverage"],
    rule: "No source function exceeds the CRAP threshold.",
    fix: "Add tests for, or simplify, the reported functions.",
  },
  {
    id: "deslop",
    label: "deslop",
    argv: ["bun", "run", "deslop"],
    phase: "concurrent",
    after: [],
    rule: "No AI slop patterns remain in source files.",
    fix: "Remove the patterns named in the output.",
  },
  {
    id: "mutate4ts",
    label: "mutate4ts",
    argv: ["bun", "run", "self-gate"],
    phase: "concurrent",
    after: [
      "audit",
      "typecheck",
      "lint",
      "test:coverage",
      "stepdown",
      "rule-validator",
      "crap4ts",
      "deslop",
    ],
    rule: "Every mutation under src/ is killed by the unit tests.",
    fix: "Strengthen the tests named in the mutation report.",
  },
];

export function stepRows(): readonly (readonly string[])[] {
  return steps.map((step) => [step.label, ...step.argv]);
}

export function recursionBlock(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  const active = env[VET_ACTIVE_ENV];
  if (active === undefined || active === "") return null;
  return `vet: recursive invocation inside "${active}" (args: ${
    args.slice(2).join(" ") || "(none)"
  }). Check package.json scripts shadowing a bun subcommand.`;
}

export async function main(argv: readonly string[]): Promise<number> {
  const blocked = preflight(steps);
  if (blocked !== null) {
    writeStderr(`${blocked}\n`);
    return 1;
  }
  return runMain(argv, runStep, writeStdout, writeStderr);
}

export function preflight(plan: readonly VetStep[]): string | null {
  for (const step of plan) {
    const sub = step.argv[1];
    if (step.argv[0] !== "bun" || sub === undefined || sub === "run") continue;
    if (BUN_BUILTINS.has(sub)) continue;
    return `vet: bun has no built-in "${sub}" for step "${step.id}"; upgrade bun or update scripts/vet.ts`;
  }
  return null;
}

export async function runMain(
  argv: readonly string[],
  run: StepRun = runStep,
  writeOut: (text: string) => void = writeStdout,
  writeErr: (text: string) => void = writeStderr,
): Promise<number> {
  if (argv.length > 3) return unknown(argv[3] ?? "", writeErr);
  const flag = argv[2];
  if (flag === "--help" || flag === "-h") {
    writeOut(HELP);
    return 0;
  }
  if (flag === "--quiet") return runVet(true, run, writeOut, writeErr);
  if (flag === undefined) return runVet(false, run, writeOut, writeErr);
  return unknown(flag, writeErr);
}

export async function runVet(
  quiet: boolean,
  run: StepRun = runStep,
  writeOut: (text: string) => void = writeStdout,
  writeErr: (text: string) => void = writeStderr,
): Promise<number> {
  const reporter = new Reporter({
    mode: quiet ? "quiet" : "auto",
    stream: { write: (chunk) => writeErr(chunk), isTTY: process.stderr.isTTY, ...ttySize() },
    stdout: { write: (chunk) => writeOut(chunk) },
  });
  const controller = new AbortController();
  const signals = attachOsSignals(controller);
  try {
    const outcome = await runGate(toGateSteps(run), {
      signal: controller.signal,
      onEvent: (event) => reporter.onEvent(event),
    });
    if (!outcome.ok) {
      for (const failure of outcome.failures) {
        const step = steps.find((candidate) => candidate.id === failure.id);
        if (step !== undefined) reportFailure(step, failure, writeErr);
      }
    }
    return signals.terminationCode() ?? outcome.exitCode;
  } finally {
    signals.detach();
    reporter.dispose();
  }
}

function toGateSteps(run: StepRun): GateStep[] {
  return steps.map((step) => {
    return new GateStep({
      id: step.id,
      label: step.label,
      kind: step.phase,
      after: [...step.after],
      run: (signal: AbortSignal) => run(step.id, step.argv, signal),
    });
  });
}

function reportFailure(step: VetStep, failure: FailedStep, writeErr: (text: string) => void): void {
  writeErr(
    `gate: FAILED at ${step.label} (${
      failure.spawnError === undefined ? `exit ${failure.exitCode}` : "could not start"
    })\n`,
  );
  if (failure.spawnError !== undefined) writeErr(`  error: ${failure.spawnError}\n`);
  writeErr(`  rule: ${step.rule}\n`);
  writeErr(`  command: ${step.argv.join(" ")}\n`);
  writeErr("  files: selected by this check\n");
  writeErr(
    `  fix: ${failure.spawnError === undefined ? step.fix : `Ensure the command and its required inputs exist. ${step.fix}`}\n`,
  );
  writeErr("  rerun: bun run vet\n");
}

function unknown(flag: string, writeErr: (text: string) => void): number {
  writeErr(`vet: unknown argument ${flag}\n`);
  return 2;
}

export async function runStep(
  id: string,
  argv: readonly string[],
  signal: AbortSignal,
): Promise<StepOutcome> {
  return runCommandStep(argv, {
    signal,
    env: { [VET_ACTIVE_ENV]: id },
  });
}

function writeStdout(text: string): void {
  process.stdout.write(text);
}

function writeStderr(text: string): void {
  process.stderr.write(text);
}

if (import.meta.main) {
  const recursive = recursionBlock(process.argv, process.env);
  if (recursive !== null) {
    writeStderr(`${recursive}\n`);
    process.exit(2);
  }
  process.exit(await main(process.argv));
}
