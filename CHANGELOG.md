# mutate4ts

## 3.2.2

### Patch Changes

- ff2ee36: Clamp host available memory to the cgroup limit before admitting workers, so a memory-limited container cannot oversubscribe the machine.
- ff2ee36: Hash every regular input file into the coverage cache key so data fixtures cannot be missed, and read coverageDir line by line so commented-out values are ignored.
- ff2ee36: Reclaim the shared cwd test lock when its owning process has died, so a killed run no longer leaves the hook tests waiting forever.
- ff2ee36: Build coverage workers as copies of one measured sandbox so the cache key describes every worker tree. Abort sibling slices and kill active processes when gate acquisition fails, and pass the abort signal into mutant-worker acquisition.
- ff2ee36: Reconcile the isolation, coverage and admission fixes with the relocated engine modules. Hash hidden tabular fixtures into the coverage key, parse coverageDir after comments, cancel sibling mutant workers on gate failure, and prove the cgroup clamp at the snapshot and gate boundaries.
- ff2ee36: Remeasure the mutation baseline against the relocated engine files and record a margin for load-dependent timeout classification.

## 3.2.1

### Patch Changes

- 99cbb3e: Update dependencies, migrate to the Effect 4 API, and keep TypeScript on 6.x so the AST API stays available. Stdin tests now use in-process streams instead of the terminal's stdin.
- b84a87a: Deepen coverage collection in `src/engine/`, refactor `src/cli` and `src/file-contract`, split `speed.test.ts` by subject, and trim `vet/` and `quality-gate/`.

## 3.2.0

### Minor Changes

- 72b4487: Inject `--bail=1` into bun test commands so mutation runs stop at the first failing test, and track active child processes so an interrupt kills every worker.
- c5f1254: Split coverage collection into a dedicated module and cache the resulting index outside the project, keyed by the source tree and test command, so unchanged runs skip collection.
- 35c5039: Mutate multiple source files concurrently within the memory budget and shard result and coverage caches per process so parallel workers never overwrite each other's entries.
- 52ebde4: Keep mutation runs out of the working tree: use per-worker copies, skip the repository's `.git` directory, store caches in the OS cache directory, and cap concurrency with a memory gate.
- a6d5fc3: Measure each test process's peak memory and use a memory budget to decide how many parallel workers a run can safely admit.
- b72ae73: Document parallel vet checks and mutation runs that leave the working tree untouched, including the new cache locations and memory-based concurrency cap.
- 4587106: Run independent vet checks concurrently, cancel in-flight checks on the first failure, and report each check's rule, command, fix, and rerun instruction.
- a99cdd1: Simplify the agent instructions and correct documentation paths to the relocated engine score modules.

### Patch Changes

- 54da3d4: Ban raw `JSON.parse` in source with a lint rule that points to arktype at system boundaries, keeping the baseline reader exception whose per-key error messages are a tested contract.
- 310c843: Add benchmark scripts for comparing engine runs, measuring wall time and memory, and exercising individual phases.
- affbe30: Let the benchmark harness generate multiple source files so concurrent mutation runs can be compared against a single-source baseline.
- 2c38e1c: Refresh the development toolchain, including oxlint and rule-validator, and conform the tests to the updated linter rules.
- 7d71bd6: Fix concurrency and cache correctness issues found in review: stop sibling workers on failure, keep cache flushes and coverage keys consistent, restrict bail injection to Bun commands, make report output deterministic, and tighten gate and benchmark error handling.
- 71de881: Split broad CLI and engine unit tests into focused one-behavior cases so failures name the contract that broke.
- f202573: Split file-contract tests into focused one-behavior cases and isolate their temporary projects between tests.
- 02d6cac: Split gate-hook and pack tests into focused one-behavior cases and make the vet gate's output writer injectable so it can be asserted without capturing global streams.
- 60f66ef: Add coverage for mutation sites preserving their reported column.
- c47d6b9: Add repository configuration tests that keep the coverage floor at 0.95 and package scripts limited to Bun and TypeScript.

## 3.1.1

### Patch Changes

- 43fa67f: Allow the CI-measured survivor counts in the local self-gate baseline.

## 3.1.0

### Minor Changes

- 93ff592: Document coverage-scoped parallel mutation runs, `--concurrency`, `--no-cache`, and `(no coverage)` survivors.
- 93ff592: Run mutants in parallel worker copies, select only covering test files for `bun test`, report uncovered mutants as survived, and cache results for repeat runs.

### Patch Changes

- 93ff592: Add a benchmark harness that compares old and new engine outcomes and wall time.
- 93ff592: Keep root-level coverage output out of sandbox copies and test discovery, and move the lcov parser into its own module.

## 3.0.1

### Patch Changes

- 708e3d6: Stop bundling dependencies into dist; smaller package.
- c4fc3a5: Wire the standalone package to the 10-step vet pipeline, changesets, and npm Trusted Publishing.

## 3.0.0

### Major Changes

- c7bf26b: No-targeting invocation now runs a full-project discovery scan instead of mutating cwd-only defaults. Add file-list targeting (`--files`, `--files-from`, legacy optional `<sourceFile>`), JSON quality reports, on-disk baseline at `.quality/mutate4ts-baseline.json`, and `--scan` behavior per the shared file-scoped quality gate ADR.

## 2.0.1

### Patch Changes

- e1fd5a5: Fix every mutant erroring when the baseline run takes more than 5 s. The mutant timeout is now
  rounded up to an integer, because Bun rejects a fractional `timeout`. The report now prints the
  message of each errored mutant, once per distinct message, so an all-error run says why.

## 2.0.0

### Major Changes

- 382229b: Exit codes changed. Usage errors now exit 2 (they exited 1 before, the same as surviving mutants).
  Errored mutations now exit 3. Timed-out mutations now count as killed.
  When a run has both survivors and errors, the exit code is the highest one (3).
  A failed source restore now exits 4, because the file may still contain a mutation.
  See docs/adr/0001-mutation-exit-codes.md.

## 1.0.1

### Patch Changes

- 9c1d9c2: Released from the ts-quality monorepo: the `mutate4ts` bin runs from the shipped TypeScript source (so it links on a fresh install before any build), the mutator registry uses `isTarget` for its node predicate, and the dev-tool graph is audit-clean.
