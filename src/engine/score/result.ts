import type { MutationSite } from "../../mutations/registry.ts";
import type { StoredOutcome } from "../speed/cache.ts";

export type MutationOutcome =
  | { readonly status: "killed"; readonly exitCode: number }
  | { readonly status: "survived"; readonly reason?: "no-coverage" }
  | { readonly status: "timeout"; readonly timeoutMs: number }
  | { readonly status: "error"; readonly message: string };

export class MutationResult {
  readonly #site: MutationSite;
  readonly #outcome: MutationOutcome;
  readonly #durationMs: number;
  readonly #testOutput: string;

  constructor(
    site: MutationSite,
    outcome: MutationOutcome,
    durationMs: number,
    testOutput: string,
  ) {
    this.#site = site;
    this.#outcome = outcome;
    this.#durationMs = durationMs;
    this.#testOutput = testOutput;
  }

  get site(): MutationSite {
    return this.#site;
  }

  get outcome(): MutationOutcome {
    return this.#outcome;
  }

  get durationMs(): number {
    return this.#durationMs;
  }

  get testOutput(): string {
    return this.#testOutput;
  }

  get noCoverage(): boolean {
    return this.#outcome.status === "survived" && this.#outcome.reason === "no-coverage";
  }

  get errorMessage(): string | null {
    if (this.#outcome.status !== "error") return null;
    return this.#outcome.message;
  }

  toStored(): StoredOutcome | null {
    const outcome = this.#outcome;
    if (outcome.status === "killed") return { status: "killed", exitCode: outcome.exitCode };
    if (outcome.status === "timeout" || outcome.status === "error") return null;
    if (outcome.reason === "no-coverage") return { status: "survived", reason: "no-coverage" };
    return { status: "survived" };
  }
}

export function mutationResult(init: {
  readonly site: MutationSite;
  readonly outcome: MutationOutcome;
  readonly durationMs: number;
  readonly testOutput: string;
}): MutationResult {
  return new MutationResult(init.site, init.outcome, init.durationMs, init.testOutput);
}

export function fromStored(site: MutationSite, stored: StoredOutcome): MutationResult {
  if (stored.status === "killed")
    return new MutationResult(site, { status: "killed", exitCode: stored.exitCode }, 0, "");
  if (stored.status === "survived") {
    const outcome: MutationOutcome =
      stored.reason === "no-coverage" ? uncoveredOutcome() : { status: "survived" };
    return new MutationResult(
      site,
      outcome,
      0,
      stored.reason === "no-coverage" ? "no coverage" : "",
    );
  }
  if (stored.status === "timeout")
    return new MutationResult(site, { status: "timeout", timeoutMs: stored.timeoutMs }, 0, "");
  return new MutationResult(site, { status: "error", message: stored.message }, 0, "");
}

export function uncoveredOutcome(): MutationOutcome {
  return { status: "survived", reason: "no-coverage" };
}
