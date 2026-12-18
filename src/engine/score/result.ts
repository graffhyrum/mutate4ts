import type { MutationSite } from "../../mutations/registry.ts";
import type { StoredOutcome } from "../speed/cache/cache.ts";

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

  get site() {
    return this.#site;
  }

  get outcome() {
    return this.#outcome;
  }

  get durationMs() {
    return this.#durationMs;
  }

  get testOutput() {
    return this.#testOutput;
  }

  get noCoverage() {
    return this.#outcome.status === "survived" && this.#outcome.reason === "no-coverage";
  }

  get errorMessage() {
    if (this.#outcome.status !== "error") return null;

    return this.#outcome.message;
  }

  toStored() {
    const outcome = this.#outcome;

    if (outcome.status === "killed")
      return { status: "killed", exitCode: outcome.exitCode } satisfies StoredOutcome;

    if (outcome.status === "timeout" || outcome.status === "error") return null;

    if (outcome.reason === "no-coverage")
      return { status: "survived", reason: "no-coverage" } satisfies StoredOutcome;

    return { status: "survived" } satisfies StoredOutcome;
  }
}

export function mutationResult(init: {
  readonly site: MutationSite;
  readonly outcome: MutationOutcome;
  readonly durationMs: number;
  readonly testOutput: string;
}) {
  return new MutationResult(init.site, init.outcome, init.durationMs, init.testOutput);
}

export function fromStored(site: MutationSite, stored: StoredOutcome) {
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

export function uncoveredOutcome() {
  return { status: "survived", reason: "no-coverage" } satisfies MutationOutcome;
}
