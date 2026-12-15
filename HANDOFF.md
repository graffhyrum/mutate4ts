# Handoff: faster mutation runs

Stopped mid-implementation. No PR. Branch `cursor/fast-mutation-runs-1956` off `708e3d6` (`Stop bundling dependencies into the published dist. (#15)`). Rebase on latest `origin/main` before any PR. Do not `--no-verify`. Do not force-push. Do not publish, tag, or release.

## Goal

Make `@graffhyrum/mutate4ts` fast without weakening what it checks. One PR.

Today `src/engine/run/runner.ts` used `Bun.spawnSync` on the full test command per mutant, `src/engine/run/execute.ts` ran mutants at concurrency 1, and each mutant was written onto the real source file. A full run on `graffhyrum/crap4ts` takes hours.

Required, CLI and outputs backward compatible:

1. Coverage-based test selection. Map each source line to the test files that execute it (per-test-file granularity). Each mutant runs only its covering test files.
2. Uncovered mutants are reported as survived (no coverage) without running tests. Exit codes, scoring, and baseline semantics stay identical for the same mutant outcomes.
3. Parallel execution (`--concurrency`, default `os.availableParallelism()`). The real source tree is never mutated.
4. Bail at the first failing test.
5. Incremental cache. Skip mutants whose source content and covering test files are unchanged. Gitignored path. `--no-cache` forces a cold run (publish/CI must be able to run cold). Do not cache timeout or error.
6. Timeouts stay baseline duration times `--timeout-factor`, measured against the selected tests.

Proof required (not done): representative crap4ts slice, old engine vs new engine, per-mutant equivalence, wall times, warm-cache time, same comparison on mutate4ts itself. Harness committed as Bun/TS under `scripts/bench/`. Result table in the PR body. `bun install --frozen-lockfile && bun run vet` exits 0. Pre-commit and pre-push hooks pass. Minor changeset. Rebase on latest main first.

## Design chosen

**Per-worker temp copies, not mutant schemata.**

Mutation spans are often a single operator token (`+` to `-`) and mutants nest (binary inside null-return inside unary). A schemata ternary cannot replace an operator in place without duplicating the containing expression. Copies apply the same `applyMutation` string splice, so the file the runner loads is byte-for-byte the old mutant. The real tree is only read. Each worker owns a directory so parallel `bun test` processes do not race.

`src/engine/speed/sandbox.ts`: `fs.promises.cp` into `mkdtemp(...)/work`, skip `node_modules`, `.git`, `coverage`, `dist`, `.mutate4ts-cache`, then symlink `node_modules` (follow an existing link via `readlink`). Paths outside the project go under `sandbox/.outside/`. After copy, `bunfig.toml` in the **sandbox only** has `coverageThreshold` rewritten to `0`.

Why the threshold rewrite: crap4ts `bunfig.toml` sets `coverage = true` and `coverageThreshold = 0.95`. A one-file subset can exit 1 on the threshold even when the summary is `0 fail`. The full suite is about 99.79% lines, so the old engine almost never kills a mutant via the global threshold. Subset runs must not flip survived to killed because of that. `--coverage-threshold=0` on the CLI did **not** override bunfig (checked on Bun 1.4.5). Tests in this slice do not assert the repo bunfig's numeric threshold.

Coverage pass (`src/engine/speed/coverage.ts`): one `bun test --coverage --coverage-reporter=lcov` per discovered test file, in throwaway sandboxes, round-robin across workers. `coverageDir` is read from the sandbox bunfig (default `coverage`). LCOV `SF:` paths are made relative to the sandbox root and its `realpath`. A non-zero exit with a parsed `0 fail` is success (threshold-only). A parsed fail count above 0, a timeout, or an unparsed non-zero exit is `BaselineFailedError`. For `bun test`, this pass **replaces** `runBaseline`. Other commands still call `runBaseline` in the original cwd **before** sandboxes are copied, so acceptance exit 3 (`rm -- "$0"` during baseline, script gone from the copy) and exit 4 (script sees `.baseline-done`, replaces `src/target.ts` with a directory, `RestoreError` message uses the user path) keep working.

Cache (`src/engine/speed/cache.ts`): `.mutate4ts-cache/results.json`, arktype `type("string.json.parse")`. Modes `off` (unit tests that do not pass a cache), `use` (CLI default), `refresh` (`--no-cache`: do not read, still write). Key is sha256 of schema version, path, span, original/mutated text, source hash, covering-test content hash, test command, timeout factor. Corrupt cache becomes an empty map. Flushes are serialized in-process and written via a pid-specific temp file.

Uncovered outcome stays `status: "survived"` with `reason: "no-coverage"`. Human progress and `formatReport` append ` (no coverage)`. Score and exit codes use status only.

Selected-test timeout is `computeTimeoutMs(sum of those files' coverage durations, factor)` (floor 5000). Summing per-file durations is looser than one combined run and much tighter than the full suite. Timeouts may differ and must be explained one by one. They are not cached.

`src/engine/run/` already has 7 children. Do not add a file there. `scripts/` has 6 children after moving `scripts/crap-gate.ts` to `scripts/gate/crap-gate.ts` (`package.json` `crap4ts` script updated). `scripts/bench/` still fits the deslop width limit of 7. `src/engine/speed/` has 4 modules; two more plus a test file hits the limit of 7.

## What is done

Wired, not proven:

- `src/engine/speed/sandbox.ts` — temp copies, node_modules symlink, threshold relax.
- `src/engine/speed/bun-args.ts` — `selectedTestCommand` (drops `--bail`, adds `--bail=1`, drops positionals, keeps value-flags), `coverageArgv`, `testPositionals`.
- `src/engine/speed/coverage.ts` — discovery, parallel per-file lcov, `CoverageIndex`, `isBunTestCommand`.
- `src/engine/speed/cache.ts` — load/lookup/remember/flush.
- `src/engine/run/execute.ts` — rewritten: plan, cache, uncovered short-circuit, worker pool, sandbox apply/restore. Default concurrency 1 and cache off when the caller omits them, so existing unit tests stay on the full command.
- `src/engine/run/runner.ts` — optional `{ cwd }` on `runTestCommand`.
- `src/cli/options.ts` — `--concurrency N` (integer ≥ 1, default `availableParallelism()`), `--no-cache`. Help text updated.
- `src/cli/run/run.ts` — `bun test` collects coverage once; other commands keep `runBaseline`. Shared cache across files. Passes concurrency, project root, timeout factor, coverage.
- `src/engine/score/report.ts` — ` (no coverage)` suffix. This access is a deslop field-leak (see below).
- `.gitignore` — `.mutate4ts-cache/`.
- `scripts/crap-gate.ts` moved to `scripts/gate/crap-gate.ts`; import is `./capture.ts`.

`bun check` passed (84 files, no type errors). `stepdown-rule analyze` passed (59 files, no violations). Both were run on this tree before this handoff file existed.

## What is not done

- No tests for coverage, cache, sandbox, bail, or "original bytes unchanged".
- README not updated (limitation still says the whole command runs per site). No flag rows for `--concurrency` / `--no-cache`.
- No minor changeset.
- No `scripts/bench/compare.ts`.
- New engine never executed. No cold run, no warm run, no per-mutant diff.
- `bun run vet` not run (and cannot pass: deslop already fails).
- Hooks not exercised on a commit yet at the time this file was written.
- Not rebased onto a newer main. Not pushed. No PR.

## Known failing checks

`bun run deslop` (`deslop-please-ts`), 5 errors:

| code       | where                                   | detail                               |
| ---------- | --------------------------------------- | ------------------------------------ |
| long-file  | `src/cli/options.ts`                    | 310 lines, limit 300                 |
| long-file  | `src/cli/run/run.ts`                    | 335 lines (was 294), limit 300       |
| long-file  | `src/engine/run/execute.ts`             | 374 lines, limit 300                 |
| long-file  | `src/engine/speed/coverage.ts`          | 308 lines, limit 300                 |
| field-leak | `src/engine/run/execute.ts:22` `reason` | read in `src/engine/score/report.ts` |

Split files. Do not add modules under `src/engine/run/` (already 7 children). Suggested cuts:

- `options.ts`: move `USAGE` to a new `src/cli/usage.ts` (`src/cli` has 5 children; 6 is allowed).
- `run.ts`: move `prepareMutationRun` / `liftCoverageError` to `src/cli/run/prepare.ts` (`src/cli/run` has 3 children).
- `execute.ts`: move plan/hash/write/restore helpers into one new file under `src/engine/speed/`.
- `coverage.ts`: move the LCOV parser into `src/engine/speed/lcov.ts`.
- field-leak: stop reading `outcome.reason` outside `execute.ts`. A getter on `MutationResult` is fine (deslop treats getters as functions). Keep the stored status `survived`.

`src/engine/speed/` after `lcov.ts` + one execute-helper file + `speed.test.ts` is exactly 7 children. Do not add an eighth.

Pre-commit does not run deslop. It does run fmt check, oxlint type-aware, stepdown, and rule-validator on the staged list. Those were not re-run after the last edit. oxlint or rule-validator may still fail (no `!` assertions, no string `+`, no `as unknown as`).

Pre-push runs full `bun run vet` (10 steps, including coverage, crap4ts, deslop, and the self-gate). It will fail at deslop. The self-gate, if reached, runs `bun src/index.ts` on every non-test file under `src/` with `bun test src/cli src/engine src/file-contract src/mutations`. Do not lower thresholds or add vet steps.

## Exact next steps

1. Split the four long files and move the `reason` read so `bun run deslop` is clean. Stay inside the directory-width limits above.
2. Add tests: covered line vs uncovered line on a tiny bun project; selected command contains `--bail=1` and not the caller's paths; corrupt cache loads empty; sandbox write does not change original bytes; `executeMutations` on a directory path is still `error`; acceptance exit codes 0/1/2/3/4 still hold. Default execute path must keep concurrency 1 and cache off.
3. Update README limitation and the flag table. Add `.changeset/faster-mutation-runs.md` with `"@graffhyrum/mutate4ts": minor`.
4. `git fetch origin main` and rebase this branch onto it before the PR.
5. Bench. Old CLI is `708e3d6` (`bun src/index.ts` from that tree). New CLI is this branch. Cold new run uses `--no-cache`. Warm run is a second invocation without `--no-cache`. Compare human report lines. Strip ` (no coverage)` before comparing descriptions. Survived-with-no-coverage counts as survived. Any killed/survived mismatch is a bug. Explain every timeout mismatch. Do not cache timeouts.
6. Commit `scripts/bench/compare.ts` (Bun/TS only). Put the result table in the PR body. One PR via the platform PR tool, base `main`, branch `cursor/fast-mutation-runs-1956`. Do not use `gh` to open it.
7. `bun install --frozen-lockfile && bun run vet` must exit 0. Record vet duration and the self-gate step time. Let pre-commit and pre-push hooks run. Never `--no-verify`.

Slice (do not change it; Josh asked for representative):

| file                          | mutants (`--scan`) | why                                                                |
| ----------------------------- | ------------------ | ------------------------------------------------------------------ |
| `scripts/gate/vet.ts`         | 24                 | gate orchestrator                                                  |
| `src/cli/cli.ts`              | 87                 | CLI; uncovered lines 108 and 167                                   |
| `src/contract/read/inputs.ts` | 40                 | sparsest src/scripts line coverage in the full-suite table, 95.52% |
| `src/coverage/v8.ts`          | 77                 | core parser, heavy, 99.09%                                         |
| `src/index.ts`                | 10                 | package entry, 96.43%                                              |
| `src/score/crap/score.ts`     | 21                 | CRAP formula, 100% lines                                           |

259 sites across 6 files. Whole crap4ts repo: **1189 sites across 50 files** (`--scan`). The repo is dominated by the coverage engine, scoring, CLI, contract I/O, and gate scripts. The slice hits each of those. "Sparse" means the lowest line coverage that still has mutants, not an uncovered module: the full suite is almost entirely at or above 95% lines. CLI file order is sorted paths, not argv order.

Clone: `https://github.com/graffhyrum/crap4ts` at main, in `/tmp/crap4ts` (restored; see below). `PATH` for benches must include `~/.bun/bin` and `/tmp/crap4ts/node_modules/.bin` (a test spawns bare `oxlint`). Bun is 1.4.5 at `~/.bun/bin/bun`.

mutate4ts self comparison: 789 mutants across 32 non-test `src/` files. Command: `bun test src/cli src/engine src/file-contract src/mutations`. That suite was 191 pass / 1.86s before this change. Re-copy a clean tree from `708e3d6` for the old engine. Do not use `/tmp/mutate4ts-old` (no `.git`, killed mid-mutation, source bytes are dirty).

## Partial bench numbers

Old engine only. New engine was never started. Both benches were killed at 2026-12-14T22:41:53Z so this wrap-up could finish. No equivalence result.

**crap4ts slice, old engine** (in-place, concurrency 1, full `bun test` per mutant). Log `/tmp/bench-old/`. Start `1797286696.885816035`. Elapsed at kill: **1417s (~23.6 min)**. Progress lines: **152**. **134 KILLED, 18 TIMEOUT, 0 SURVIVED** in that prefix. Finished `scripts/gate/vet.ts` (24), `src/cli/cli.ts` (87), `src/contract/read/inputs.ts` (40). In progress: `src/coverage/v8.ts` (2 of 77). Not started: `src/index.ts` (10), `src/score/crap/score.ts` (21). About 9.3s per mutant. Rough full-slice estimate if the rate held: ~40 min. The kill left `src/coverage/v8.ts` mutated; it was `git restore`d. `/tmp/crap4ts` was clean (`main...origin/main`) after that restore.

**mutate4ts self, old engine.** Separate tree `/tmp/mutate4ts-old` (tar excluding `node_modules`, `dist`, `coverage`, `.git`; `node_modules` symlinked at the live checkout). Log `/tmp/bench-old-self/`. Start `1797287035.688203514`. Elapsed at kill: **1078s (~18.0 min)**. Progress lines: **478** of 789. **429 KILLED, 49 TIMEOUT**. Last file touched: `src/file-contract/baseline/document.ts` (51 progress lines; the file's own denominator was 82 when last inspected). Earlier files in that log: `options.ts` 139, `run.ts` 88, `targeting.ts` 26, `apply.ts` 4, `span.ts` 19, `baseline.ts` 8, `cause-message.ts` 1, `describe-failure.ts` 10, `file-ops.ts` 5, `execute.ts` 34, `runner.ts` 18, `scan.ts` 7, `timeout.ts` 3, `count.ts` 22, `exit-code.ts` 15, `report.ts` 31. Those counts are progress lines seen, not a claim that each file's mutant list was complete. **Do not reuse this tree.** It has no git metadata and was killed while a mutant was on disk.

No warm-cache time. No new-engine time. No vet duration.
