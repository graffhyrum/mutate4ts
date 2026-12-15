# mutate4ts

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
