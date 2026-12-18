import type { StepOutcome } from "../vet/step-result.ts";

export const VET_ACTIVE_ENV = "VET_ACTIVE_STEP";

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

export function recursionBlock(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
) {
  const active = env[VET_ACTIVE_ENV];

  if (active === undefined || active === "") return null;

  return `vet: recursive invocation inside "${active}" (args: ${
    args.slice(2).join(" ") || "(none)"
  }). Check package.json scripts shadowing a bun subcommand.`;
}

const BUN_BUILTINS = new Set(["run", "test", "check", "x", "audit", "build", "fmt"]);

export function preflight(plan: readonly VetStep[]) {
  for (const step of plan) {
    const sub = step.argv[1];

    if (step.argv[0] !== "bun" || sub === undefined || sub === "run") continue;

    if (BUN_BUILTINS.has(sub)) continue;

    return `vet: bun has no built-in "${sub}" for step "${step.id}"; upgrade bun or update quality-gate/vet.ts`;
  }

  return null;
}
