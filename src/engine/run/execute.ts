import { Effect } from "effect";
import { trackRun } from "../active-runs.ts";
import { join } from "node:path";
import type { MutationSite } from "../../mutations/registry.ts";
import { applyMutation } from "../ast/apply.ts";
import {
  fromStored,
  MutationResult,
  mutationResult,
  uncoveredOutcome,
  type MutationOutcome,
} from "../score/result.ts";
import { MemoryGate } from "../speed/budget/budget.ts";
import { hashContent, loadResultCache, type ResultCache } from "../speed/cache.ts";
import type { CoverageIndex } from "../speed/coverage-index/index.ts";
import { createSandbox, type ProjectSandbox } from "../speed/sandbox.ts";
import { buildPlan, restoreFile, writeMutant } from "../speed/work.ts";
import { runTest } from "./runner.ts";
import { computeTimeoutMs } from "./timeout.ts";

export type Plan = {
  readonly command: readonly string[];
  readonly timeoutMs: number;
  readonly uncovered: boolean;
  readonly key: string;
};

export type ExecuteOptions = {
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
  readonly gate?: MemoryGate;
  readonly signal?: AbortSignal;
};

function executeMutations(opts: ExecuteOptions): Effect.Effect<readonly MutationResult[], never> {
  return Effect.promise(() => trackRun(runMutants(opts)));
}

export { drainRuns as drainMutationRuns } from "../active-runs.ts";

async function runMutants(opts: ExecuteOptions): Promise<readonly MutationResult[]> {
  const root = opts.projectRoot ?? process.cwd();
  const cache = opts.cache ?? (await loadResultCache(root, "off"));
  const base = {
    root,
    filePath: opts.filePath,
    originalSource: opts.originalSource,
    testCommand: opts.testCommand,
    timeoutMs: opts.timeoutMs,
    timeoutFactor: opts.timeoutFactor ?? 2,
    coverage: opts.coverage,
    sourceHash: hashContent(opts.originalSource),
    testHashes: new Map<string, string>(),
  };
  const plans: Plan[] = [];
  for (const site of opts.sites) plans.push(await buildPlan({ ...base, site }));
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

function immediateResult(
  site: MutationSite,
  plan: Plan,
  cache: ResultCache,
): MutationResult | null {
  const cached = cache.lookup(plan.key);
  if (cached !== null && cached.status !== "timeout" && cached.status !== "error")
    return fromStored(site, cached);
  if (!plan.uncovered) return null;
  const result = new MutationResult(site, uncoveredOutcome(), 0, "no coverage");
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
  const admitted =
    opts.gate === undefined
      ? (opts.concurrency ?? 1)
      : await opts.gate.admit(opts.concurrency ?? 1);
  const count = Math.max(1, Math.min(admitted, pending.length));
  const workers: ProjectSandbox[] = [];
  try {
    workers.push(await createSandbox(root));
    for (let i = 1; i < count; i++) {
      const first = workers[0];
      if (first !== undefined) workers.push(await first.duplicate());
    }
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
    if (opts.signal?.aborted) return;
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
  if (opts.signal?.aborted) return;
  if (opts.gate !== undefined) await opts.gate.acquire();
  let result: MutationResult;
  try {
    result = await applyAndRun(opts, worker, site, plan.command, plan.timeoutMs);
  } finally {
    opts.gate?.release();
  }
  const stored = result.toStored();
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
    return await classifyWritten(opts, worker, site, command, timeoutMs);
  } finally {
    await restoreFile(dest, opts.originalSource, opts.filePath);
  }
}

async function classifyWritten(
  opts: ExecuteOptions,
  worker: ProjectSandbox,
  site: MutationSite,
  command: readonly string[],
  timeoutMs: number,
): Promise<MutationResult> {
  const started = performance.now();
  try {
    const run = await runTest({ command, timeoutMs, cwd: worker.root, signal: opts.signal });
    opts.gate?.observe(run.peakRssKb);
    const testOutput = [run.stdout, run.stderr]
      .filter((part) => part.length > 0)
      .join("\n")
      .trim();
    const durationMs = performance.now() - started;
    if (run.timedOut)
      return new MutationResult(site, { status: "timeout", timeoutMs }, durationMs, testOutput);
    if (run.exitCode !== 0)
      return new MutationResult(
        site,
        { status: "killed", exitCode: run.exitCode },
        durationMs,
        testOutput,
      );
    return (
      (await confirmFullSuite(opts, worker, site)) ??
      new MutationResult(site, { status: "survived" }, durationMs, testOutput)
    );
  } catch (err) {
    return buildErrorResult(site, err);
  }
}

async function confirmFullSuite(
  opts: ExecuteOptions,
  worker: ProjectSandbox,
  site: MutationSite,
): Promise<MutationResult | null> {
  const root = opts.projectRoot ?? process.cwd();
  const factor = opts.timeoutFactor ?? 2;
  const timeoutMs =
    opts.coverage === undefined
      ? opts.timeoutMs
      : Math.max(opts.timeoutMs, computeTimeoutMs(opts.coverage.totalDurationMs(), factor));
  const sourceBunfig = await Bun.file(join(root, "bunfig.toml"))
    .text()
    .catch(() => null);
  const sandboxBunfigPath = join(worker.root, "bunfig.toml");
  const relaxed = await Bun.file(sandboxBunfigPath)
    .text()
    .catch(() => null);
  if (sourceBunfig === null || relaxed === null || sourceBunfig === relaxed) return null;
  await Bun.write(sandboxBunfigPath, sourceBunfig);
  try {
    const run = await runTest({
      command: opts.testCommand,
      timeoutMs,
      cwd: worker.root,
      signal: opts.signal,
    });
    opts.gate?.observe(run.peakRssKb);
    const testOutput = [run.stdout, run.stderr]
      .filter((part) => part.length > 0)
      .join("\n")
      .trim();
    if (run.timedOut)
      return new MutationResult(site, { status: "timeout", timeoutMs }, 0, testOutput);
    if (run.exitCode !== 0)
      return new MutationResult(site, { status: "killed", exitCode: run.exitCode }, 0, testOutput);
    return null;
  } finally {
    await Bun.write(sandboxBunfigPath, relaxed);
  }
}

function buildErrorResult(site: MutationSite, err: unknown): MutationResult {
  const message = err instanceof Error ? err.message : String(err);
  return new MutationResult(site, { status: "error", message }, 0, "");
}

export { executeMutations };
export { mutationResult, MutationResult };
export type { MutationOutcome };
