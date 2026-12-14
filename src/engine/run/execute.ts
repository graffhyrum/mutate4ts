import { mkdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Effect } from "effect";
import type { MutationSite } from "../../mutations/registry.ts";
import { applyMutation } from "../ast/apply.ts";
import { FileError, RestoreError } from "../io/file-ops.ts";
import { selectedTestCommand } from "../speed/bun-args.ts";
import {
  hashContent,
  loadResultCache,
  mutantKey,
  type ResultCache,
  type StoredOutcome,
} from "../speed/cache.ts";
import type { CoverageIndex } from "../speed/coverage.ts";
import { createSandbox, type ProjectSandbox } from "../speed/sandbox.ts";
import { computeTimeoutMs } from "./timeout.ts";
import { runTestCommand } from "./runner.ts";

type MutationOutcome =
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
}

export function mutationResult(init: {
  readonly site: MutationSite;
  readonly outcome: MutationOutcome;
  readonly durationMs: number;
  readonly testOutput: string;
}): MutationResult {
  return new MutationResult(init.site, init.outcome, init.durationMs, init.testOutput);
}

export function outcomeErrorText(outcome: MutationOutcome): string | null {
  if (outcome.status !== "error") return null;
  return outcome.message;
}

type ExecuteOptions = {
  readonly sites: readonly MutationSite[];
  readonly filePath: string;
  readonly originalSource: string;
  readonly testCommand: readonly string[];
  readonly timeoutMs: number;
  readonly onProgress: (current: number, total: number, result: MutationResult) => void;
  readonly concurrency?: number;
  readonly projectRoot?: string;
  readonly coverage?: CoverageIndex;
  readonly timeoutFactor?: number;
  readonly cache?: ResultCache;
};

type Plan = {
  readonly command: readonly string[];
  readonly timeoutMs: number;
  readonly uncovered: boolean;
  readonly key: string;
};

function executeMutations(opts: ExecuteOptions): Effect.Effect<readonly MutationResult[], never> {
  return Effect.promise(() => runMutants(opts));
}

async function runMutants(opts: ExecuteOptions): Promise<readonly MutationResult[]> {
  const root = opts.projectRoot ?? process.cwd();
  const cache = opts.cache ?? (await loadResultCache(root, "off"));
  const sourceHash = hashContent(opts.originalSource);
  const testHashes = new Map<string, string>();
  const plans: Plan[] = [];
  for (const site of opts.sites)
    plans.push(await buildPlan(opts, root, site, sourceHash, testHashes));
  const results = new Array<MutationResult>(opts.sites.length);
  const pending: number[] = [];
  const state = { finished: 0 };
  for (let index = 0; index < plans.length; index++) {
    const site = opts.sites[index];
    const plan = plans[index];
    if (site === undefined || plan === undefined) continue;
    const done = immediateResult(site, plan, cache);
    if (done === null) {
      pending.push(index);
      continue;
    }
    results[index] = done;
    state.finished += 1;
    opts.onProgress(state.finished, opts.sites.length, done);
  }
  if (pending.length > 0) await runPending(opts, cache, plans, results, pending, state);
  await cache.flush();
  return results;
}

async function buildPlan(
  opts: ExecuteOptions,
  root: string,
  site: MutationSite,
  sourceHash: string,
  testHashes: Map<string, string>,
): Promise<Plan> {
  const lines = linesTouched(opts.originalSource, site.span.start, site.span.end);
  const tests = opts.coverage?.coveringTests(opts.filePath, lines) ?? null;
  const uncovered = tests !== null && tests.length === 0;
  const command =
    tests === null || tests.length === 0
      ? opts.testCommand
      : selectedTestCommand(opts.testCommand, tests);
  const timeoutMs =
    tests === null || tests.length === 0
      ? opts.timeoutMs
      : computeTimeoutMs(opts.coverage?.durationMs(tests) ?? 0, opts.timeoutFactor ?? 2);
  const testsHash =
    tests === null
      ? hashContent(opts.testCommand.join("\0"))
      : await hashTests(root, tests, testHashes);
  return {
    command,
    timeoutMs,
    uncovered,
    key: mutantKey({
      filePath: opts.filePath,
      start: site.span.start,
      end: site.span.end,
      originalText: site.originalText,
      mutatedText: site.mutatedText,
      sourceHash,
      testsHash,
      testCommand: opts.testCommand.join("\0"),
      timeoutFactor: opts.timeoutFactor ?? 2,
    }),
  };
}

function immediateResult(
  site: MutationSite,
  plan: Plan,
  cache: ResultCache,
): MutationResult | null {
  const cached = cache.lookup(plan.key);
  if (cached !== null && cached.status !== "timeout" && cached.status !== "error") {
    return resultFromStored(site, cached);
  }
  if (!plan.uncovered) return null;
  const result = new MutationResult(
    site,
    { status: "survived", reason: "no-coverage" },
    0,
    "no coverage",
  );
  cache.remember(plan.key, { status: "survived", reason: "no-coverage" });
  return result;
}

async function runPending(
  opts: ExecuteOptions,
  cache: ResultCache,
  plans: readonly Plan[],
  results: MutationResult[],
  pending: readonly number[],
  state: { finished: number },
): Promise<void> {
  const root = opts.projectRoot ?? process.cwd();
  const count = Math.max(1, Math.min(opts.concurrency ?? 1, pending.length));
  const template = await createSandbox(root);
  try {
    const workers: ProjectSandbox[] = [];
    for (let i = 0; i < count; i++) workers.push(await template.duplicate());
    try {
      const cursor = { next: 0 };
      const errors: unknown[] = [];
      await Promise.all(
        workers.map(async (worker) => {
          try {
            await drainWorker(worker, cursor, opts, cache, plans, results, pending, state);
          } catch (err) {
            errors.push(err);
          }
        }),
      );
      const failure = errors[0];
      if (failure !== undefined) throw failure;
    } finally {
      await Promise.all(workers.map((worker) => worker.remove()));
    }
  } finally {
    await template.remove();
  }
}

async function drainWorker(
  worker: ProjectSandbox,
  cursor: { next: number },
  opts: ExecuteOptions,
  cache: ResultCache,
  plans: readonly Plan[],
  results: MutationResult[],
  pending: readonly number[],
  state: { finished: number },
): Promise<void> {
  for (;;) {
    const slot = cursor.next;
    cursor.next += 1;
    if (slot >= pending.length) return;
    await runSlot(opts, cache, plans, results, pending, state, worker, slot);
  }
}

async function runSlot(
  opts: ExecuteOptions,
  cache: ResultCache,
  plans: readonly Plan[],
  results: MutationResult[],
  pending: readonly number[],
  state: { finished: number },
  worker: ProjectSandbox,
  slot: number,
): Promise<void> {
  const index = pending[slot];
  if (index === undefined) return;
  const site = opts.sites[index];
  const plan = plans[index];
  if (site === undefined || plan === undefined) return;
  const result = await applyAndRun(opts, worker, site, plan.command, plan.timeoutMs);
  const stored = toStored(result.outcome);
  if (stored !== null) cache.remember(plan.key, stored);
  results[index] = result;
  state.finished += 1;
  opts.onProgress(state.finished, opts.sites.length, result);
}

async function applyAndRun(
  opts: ExecuteOptions,
  worker: ProjectSandbox,
  site: MutationSite,
  command: readonly string[],
  timeoutMs: number,
): Promise<MutationResult> {
  const dest = worker.mappedPath(opts.filePath);
  const mutated = applyMutation(opts.originalSource, site.span, site.mutatedText);
  try {
    await writeMutant(opts.filePath, dest, mutated);
  } catch (err) {
    return buildErrorResult(site, err);
  }
  try {
    return classifyWritten(worker, site, command, timeoutMs);
  } finally {
    await restoreFile(dest, opts.originalSource, opts.filePath);
  }
}

function classifyWritten(
  worker: ProjectSandbox,
  site: MutationSite,
  command: readonly string[],
  timeoutMs: number,
): MutationResult {
  const started = performance.now();
  try {
    const run = runTestCommand(command, timeoutMs, { cwd: worker.root });
    const testOutput = [run.stdout, run.stderr]
      .filter((part) => part.length > 0)
      .join("\n")
      .trim();
    const durationMs = performance.now() - started;
    if (run.timedOut)
      return new MutationResult(site, { status: "timeout", timeoutMs }, durationMs, testOutput);
    if (run.exitCode !== 0) {
      return new MutationResult(
        site,
        { status: "killed", exitCode: run.exitCode },
        durationMs,
        testOutput,
      );
    }
    return new MutationResult(site, { status: "survived" }, durationMs, testOutput);
  } catch (err) {
    return buildErrorResult(site, err);
  }
}

async function hashTests(
  root: string,
  files: readonly string[],
  memo: Map<string, string>,
): Promise<string> {
  const parts: string[] = [];
  for (const file of [...files].sort()) {
    let hashed = memo.get(file);
    if (hashed === undefined) {
      const abs = join(root, file);
      const body = (await Bun.file(abs).exists()) ? await Bun.file(abs).text() : "";
      hashed = hashContent(body);
      memo.set(file, hashed);
    }
    parts.push(`${file}\n${hashed}`);
  }
  return hashContent(parts.join("\n"));
}

function linesTouched(source: string, start: number, end: number): number[] {
  const last = end > start ? end - 1 : start;
  const startLine = source.slice(0, start).split("\n").length;
  const endLine = source.slice(0, last).split("\n").length;
  const lines: number[] = [];
  for (let line = startLine; line <= endLine; line++) lines.push(line);
  return lines;
}

async function writeMutant(sourcePath: string, dest: string, content: string): Promise<void> {
  const info = await stat(sourcePath).catch((cause: unknown) => {
    throw new FileError({ path: sourcePath, cause });
  });
  if (!info.isFile()) throw new FileError({ path: sourcePath, cause: new Error("not a file") });
  await mkdir(dirname(dest), { recursive: true });
  try {
    await Bun.write(dest, content);
  } catch (cause) {
    throw new FileError({ path: sourcePath, cause });
  }
}

async function restoreFile(dest: string, original: string, reportedPath: string): Promise<void> {
  try {
    await Bun.write(dest, original);
  } catch (cause) {
    throw new RestoreError({ path: reportedPath, cause });
  }
}

function resultFromStored(site: MutationSite, stored: StoredOutcome): MutationResult {
  if (stored.status === "killed") {
    return new MutationResult(site, { status: "killed", exitCode: stored.exitCode }, 0, "");
  }
  if (stored.status === "survived") {
    const uncovered = stored.reason === "no-coverage";
    const outcome = uncovered
      ? { status: "survived" as const, reason: "no-coverage" as const }
      : { status: "survived" as const };
    return new MutationResult(site, outcome, 0, uncovered ? "no coverage" : "");
  }
  if (stored.status === "timeout") {
    return new MutationResult(site, { status: "timeout", timeoutMs: stored.timeoutMs }, 0, "");
  }
  return new MutationResult(site, { status: "error", message: stored.message }, 0, "");
}

function toStored(outcome: MutationOutcome): StoredOutcome | null {
  if (outcome.status === "killed") return { status: "killed", exitCode: outcome.exitCode };
  if (outcome.status === "timeout" || outcome.status === "error") return null;
  if (outcome.reason === "no-coverage") return { status: "survived", reason: "no-coverage" };
  return { status: "survived" };
}

function buildErrorResult(site: MutationSite, err: unknown): MutationResult {
  const message = err instanceof Error ? err.message : String(err);
  return new MutationResult(site, { status: "error", message }, 0, "");
}

export { executeMutations };
export type { MutationOutcome, ExecuteOptions };
