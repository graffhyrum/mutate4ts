import { join } from "node:path";
import type { MutationSite } from "../mutations/registry.ts";
import { applyMutation } from "./ast/apply.ts";
import { MutationResult } from "./score/result.ts";
import { restoreFile, writeMutant } from "./speed/work/work.ts";
import type { ResultCache } from "./speed/cache/cache.ts";
import { createSandbox } from "./speed/sandbox/sandbox.ts";
import type { ProjectSandbox } from "./speed/sandbox/sandbox.ts";
import { runTest } from "./run/runner.ts";
import { computeTimeoutMs, killActiveProcesses } from "./run/timeout.ts";
import type { CoverageIndex } from "./speed/coverage-index/index/index.ts";
import type { MemoryGate } from "./speed/budget/budget.ts";

type WorkerPlan = {
  readonly command: readonly string[];
  readonly timeoutMs: number;
  readonly uncovered: boolean;
  readonly key: string;
};

type WorkerOptions = {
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
  readonly gate?: MemoryGate;
  readonly signal?: AbortSignal;
};

export async function runPending(
  opts: WorkerOptions,
  cache: ResultCache,
  plans: readonly WorkerPlan[],
  results: MutationResult[],
  pending: readonly number[],
  state: { finished: number },
) {
  const root = opts.projectRoot ?? process.cwd();

  const admitted =
    opts.gate === undefined
      ? (opts.concurrency ?? 1)
      : await opts.gate.admit(opts.concurrency ?? 1);

  const count = Math.max(1, Math.min(admitted, pending.length));
  const workers: ProjectSandbox[] = [];

  const controller = new AbortController();

  const signal =
    opts.signal === undefined
      ? controller.signal
      : AbortSignal.any([opts.signal, controller.signal]);

  const local = { ...opts, signal };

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
          await drainWorker(worker, cursor, local, cache, plans, results, pending, state);
        } catch (err) {
          killActiveProcesses();

          controller.abort();

          errors.push(err);
        }
      }),
    );

    const failure = errors[0];

    if (failure !== undefined) throw failure;
  } finally {
    controller.abort();

    await Promise.all(workers.map((worker) => worker.remove()));
  }
}

async function drainWorker(
  worker: ProjectSandbox,
  cursor: { next: number },
  opts: WorkerOptions,
  cache: ResultCache,
  plans: readonly WorkerPlan[],
  results: MutationResult[],
  pending: readonly number[],
  state: { finished: number },
) {
  for (;;) {
    if (opts.signal?.aborted) return;

    const slot = cursor.next;

    cursor.next += 1;

    if (slot >= pending.length) return;

    await runSlot(opts, cache, plans, results, pending, state, worker, slot);
  }
}

async function runSlot(
  opts: WorkerOptions,
  cache: ResultCache,
  plans: readonly WorkerPlan[],
  results: MutationResult[],
  pending: readonly number[],
  state: { finished: number },
  worker: ProjectSandbox,
  slot: number,
) {
  const index = pending[slot];

  if (index === undefined) return;

  const site = opts.sites[index];
  const plan = plans[index];

  if (site === undefined || plan === undefined) return;

  if (opts.signal?.aborted) return;

  if (opts.gate !== undefined) await opts.gate.acquire(opts.signal);

  let result: MutationResult;

  try {
    result = await applyAndRun(opts, worker, site, plan.command, plan.timeoutMs);
  } finally {
    opts.gate?.release();
  }

  if (opts.signal?.aborted) return;

  const stored = result.toStored();

  if (stored !== null) cache.remember(plan.key, stored);

  results[index] = result;

  state.finished += 1;

  opts.onProgress(state.finished, opts.sites.length, result);
}

async function applyAndRun(
  opts: WorkerOptions,
  worker: ProjectSandbox,
  site: MutationSite,
  command: readonly string[],
  timeoutMs: number,
) {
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
  opts: WorkerOptions,
  worker: ProjectSandbox,
  site: MutationSite,
  command: readonly string[],
  timeoutMs: number,
) {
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

async function confirmFullSuite(opts: WorkerOptions, worker: ProjectSandbox, site: MutationSite) {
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

function buildErrorResult(site: MutationSite, err: unknown) {
  const message = err instanceof Error ? err.message : String(err);

  return new MutationResult(site, { status: "error", message }, 0, "");
}
