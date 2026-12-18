import { Effect } from "effect";
import { trackRun } from "../active-runs.ts";
import { runPending } from "../mutant-worker.ts";
import type { MutationSite } from "../../mutations/registry.ts";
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
import { buildPlan } from "../speed/work.ts";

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

function executeMutations(opts: ExecuteOptions) {
  return Effect.promise(() => trackRun(runMutants(opts)));
}

export { drainRuns as drainMutationRuns } from "../active-runs.ts";

async function runMutants(opts: ExecuteOptions) {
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

function immediateResult(site: MutationSite, plan: Plan, cache: ResultCache) {
  const cached = cache.lookup(plan.key);

  if (cached !== null && cached.status !== "timeout" && cached.status !== "error")
    return fromStored(site, cached);

  if (!plan.uncovered) return null;

  const result = new MutationResult(site, uncoveredOutcome(), 0, "no coverage");

  cache.remember(plan.key, { status: "survived", reason: "no-coverage" });

  return result;
}

export { executeMutations };

export { mutationResult, MutationResult };

export type { MutationOutcome };
