import { Capture, capture, stream } from "./gate/capture.ts";

const HELP = `Usage: bun run vet [--quiet]

Run the quality gates in order and stop at the first non-zero exit.

      --quiet   Print output only from a gate that fails
  -h, --help    Show this help
`;

type Step = {
  readonly label: string;
  readonly argv: readonly string[];
  readonly live?: boolean;
};

type RunArgv = (argv: readonly string[], live: boolean) => Promise<Capture>;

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

export function stepRows(): readonly (readonly string[])[] {
  return steps.map(stepRow);
}

function stepRow(step: Step): readonly string[] {
  return [step.label, step.live === true ? "live" : "quiet", ...step.argv];
}

export async function main(argv: readonly string[]): Promise<number> {
  return runMain(argv, execute, writeStdout, writeStderr);
}

export async function runMain(
  argv: readonly string[],
  run: RunArgv,
  writeOut: (text: string) => void,
  writeErr: (text: string) => void,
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
  run: RunArgv,
  writeOut: (text: string) => void,
  writeErr: (text: string) => void,
): Promise<number> {
  for (const step of steps) {
    const code = await runStep(step, quiet, run, writeOut, writeErr);
    if (code !== 0) return code;
  }
  return 0;
}

async function runStep(
  step: Step,
  quiet: boolean,
  run: RunArgv,
  writeOut: (text: string) => void,
  writeErr: (text: string) => void,
): Promise<number> {
  if (!quiet) writeErr(`vet: ${step.label}\n`);
  const result = await run(step.argv, step.live === true);
  if (result.exitCode === 0) {
    if (!quiet) writeErr(`vet: ${step.label} ok\n`);
    return 0;
  }
  reportFailure(step.label, result, writeOut, writeErr);
  return result.exitCode;
}

function reportFailure(
  label: string,
  result: Capture,
  writeOut: (text: string) => void,
  writeErr: (text: string) => void,
): void {
  writeErr(`vet: step "${label}" failed (exit ${result.exitCode})\n`);
  if (result.stdout.length > 0) writeOut(result.stdout);
  if (result.stderr.length > 0) writeErr(result.stderr);
}

function unknown(flag: string, writeErr: (text: string) => void): number {
  writeErr(`vet: unknown argument ${flag}\n`);
  return 2;
}

export async function execute(argv: readonly string[], live: boolean): Promise<Capture> {
  if (!live) return capture(argv);
  const exitCode = await stream(argv, { live: true });
  return new Capture(exitCode, "", "");
}

function writeStdout(text: string): void {
  process.stdout.write(text);
}

function writeStderr(text: string): void {
  process.stderr.write(text);
}

if (import.meta.main) process.exit(await main(process.argv));
