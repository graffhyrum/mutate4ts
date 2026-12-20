<div align="center">

<img src="https://raw.githubusercontent.com/graffhyrum/mutate4ts/main/docs/assets/banner.svg" alt="mutate4ts" width="480" height="96">

[![Bun 1.4.5](https://img.shields.io/badge/Bun-1.4.5-f9f1e1?logo=bun)](https://bun.sh)
[![npm](https://img.shields.io/badge/npm-%40graffhyrum%2Fmutate4ts-cb3837)](https://www.npmjs.com/package/@graffhyrum/mutate4ts)

**Mutation testing for TypeScript: break the code on purpose, then find out which tests noticed.**

You run mutate4ts on a file you already test with a command such as `bun test`. mutate4ts reads no config file. Install the published package with Bun 1.4.5, or clone this repository to work on it.

```bash
bun add -d @graffhyrum/mutate4ts
```

[Quick example](#quick-example) · [Mutation operators](#mutation-operators) · [Exit codes](#exit-codes) · [Baselines](#baselines) · [FAQ](#faq)

</div>

## TL;DR

**The problem.** A passing test suite says nothing about faults you never wrote a test for. Coverage tells you which lines ran, not whether an assertion would catch a wrong value on one of those lines.

**The solution.** `mutate4ts` makes small, mechanical changes to a source file, runs your tests against each one, and reports which changes survived. A survivor is a fault your suite did not detect.

**Why use mutate4ts?**

| Feature                | What you get                                                                               |
| ---------------------- | ------------------------------------------------------------------------------------------ |
| Scan first             | `--scan` lists mutation sites without running tests                                        |
| Four operator families | Binary, unary, literal, and null-return mutations                                          |
| Your test command      | `--test-command` replaces the default `bun test`                                           |
| Fast, scoped runs      | `bun test` runs only covering test files, in parallel, with an incremental cache           |
| Scoped runs            | `--lines` limits the run to specific line numbers                                          |
| Explicit exit codes    | Killed, survivor, errored, failed restore, and interrupt each map to a distinct code       |
| Baseline gating        | `.quality/mutate4ts-baseline.json` lets you fail on regressions instead of absolute counts |

## Quick example

You need [Bun](https://bun.sh) 1.4.5. From this directory, after `bun install` at the repository root, list mutation sites without running tests:

```bash
bun src/index.ts --help
bun src/index.ts --scan src/exit-code.ts
```

`--help` exits 0. `--scan` prints `Found N mutation sites:` and then one line per site, with the path, line, column, and replacement, and exits 0 — that 0 means the list was printed, not that a mutation was killed.

Now run the mutations and their tests:

```bash
bun src/index.ts src/exit-code.ts
bun src/index.ts src/exit-code.ts --test-command "bun test"
bun src/index.ts src/exit-code.ts --lines 10,20
bun src/index.ts src/exit-code.ts --timeout-factor 3
bun src/index.ts src/exit-code.ts --verbose
```

Omit `--scan` and pass a source file when you want the tests to run.

## Design philosophy

1. **Look before you mutate.** `--scan` shows exactly what will be changed and where, so a surprise in the report is never a surprise about the input.
2. **Your tests, your runner.** `mutate4ts` mutates source and invokes a command; it does not replace your test framework. The default is `bun test`.
3. **Distinct failure modes.** A survivor, an errored mutation, a failed restore, and an interrupt are different events with different exit codes, so CI can treat them differently.
4. **Fail closed on restore.** A failed restore exits 4 — a mutated source left on disk is never reported as a passing run.
5. **Baselines gate regressions.** A stored survivor count turns "zero survivors ever" into "no more survivors than before" — see [the exit-code decision](docs/adr/0001-mutation-exit-codes.md).

## Comparison with alternatives

| Tool                            | Approach                                                          | Trade-off vs mutate4ts                                                                                      |
| ------------------------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Coverage report                 | Marks executed lines                                              | Execution is not detection; a mutant can run on a covered line and still survive                            |
| Stryker (JavaScript/TypeScript) | Full mutation-testing framework with many operators and reporters | Broader ecosystem; mutate4ts is a small Bun CLI with four operator families and explicit process exit codes |
| Manual fault injection          | You edit the file and rerun tests by hand                         | Repeatable in mutate4ts, with restore handling and a baseline contract                                      |
| `mutate4ts`                     | Operator-based mutation plus your test command                    | Limited operator set and TypeScript-focused; not a replacement for a general test runner                    |

## Installation

From the `ts-quality` repository root:

```bash
bun install
cd packages/mutate4ts
```

`package.json` sets `"packageManager": "bun@1.4.5"` and the `bin` is `src/index.ts`. The package is published to npm as `@graffhyrum/mutate4ts`; GitHub release tarballs remain available as an install option.

## Quick start

1. `bun src/index.ts --scan <file.ts>` to see the mutation sites.
2. `bun src/index.ts <file.ts>` to run each mutation against the default `bun test`.
3. Change the command with `--test-command` if your suite uses something else.
4. Narrow a noisy run with `--lines` or raise the timeout bound with `--timeout-factor` (default 2).
5. Add `--verbose` when you need to see more of each run.
6. Seed a baseline (below) so subsequent runs fail only on new survivors.

## Mutation operators

The operators live under `src/mutations/`:

| File             | Changes                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------ |
| `binary.ts`      | Swaps `+`/`-`, `*`/`/`, `&&`/`                                                                   |     | `, `==`/`!=`, `===`/`!==`, `>`/`>=`, and `<`/`<=`. A `+` with a string or template operand is skipped. |
| `unary.ts`       | Removes a prefix `!` or a prefix `-`.                                                            |
| `literal.ts`     | Swaps `true`/`false`, and swaps the numeric literals `0`/`1`.                                    |
| `null-return.ts` | Replaces a return value, a variable initializer, or an assignment's right-hand side with `null`. |

```text
source file ──► mutation operators ──► one mutated file per site
                                             │
                              ┌──────────────┼──────────────┐
                              ▼              ▼              ▼
                        run tests       restore file     classify result
                              │              │              │
                              └──────────────┼──────────────┘
                                             ▼
                          killed | timed-out | survivor | errored | ...
                                             ▼
                                  exit code + score report
```

## Command reference

| Flag                     | Effect                                                              |
| ------------------------ | ------------------------------------------------------------------- |
| `--help`                 | Show flags; exits 0                                                 |
| `--scan <file.ts>`       | List mutation sites without running tests; exits 0                  |
| `<file.ts>` (positional) | Source file to mutate and test                                      |
| `--test-command <cmd>`   | Replace the default `bun test`                                      |
| `--lines <n,n,...>`      | Limit the run to those line numbers                                 |
| `--timeout-factor <n>`   | Multiply the baseline duration (default 2)                          |
| `--concurrency <n>`      | Parallel mutant workers (default: CPU count, capped by free memory) |
| `--no-cache`             | Rerun every mutant instead of reusing saved results                 |
| `--verbose`              | Print more of each run                                              |

`--help` shows the positional argument and the full flag list.

## Configuration

There is no config file; flags and the baseline file are the interface. A scripted gate in `package.json`:

```json
{
  "mutate4ts": "mutate4ts src/store.ts",
  "mutate4ts:scan": "mutate4ts --scan src/store.ts"
}
```

## Exit codes

`src/engine/score/exit-code.ts` maps each mutation result **when no baseline file is present**:

| Result                        | Code |
| ----------------------------- | ---- |
| Killed mutation               | 0    |
| Timed-out mutation            | 0    |
| Survivor                      | 1    |
| Fatal error before any result | 2    |
| Errored mutation              | 3    |
| Failed restore                | 4    |
| Interrupt                     | 130  |

When one run has several results, the process exits with the highest code. A timed-out mutation counts as killed in the score printed by `src/engine/score/report.ts`. `--help` and a successful `--scan` exit 0 without that score.

## Baselines

The CLI reads `.quality/mutate4ts-baseline.json` unless you pass `--baseline`. A missing file leaves the exit codes above in place. When the file exists:

- A survivor count **at or under** the stored count for that file does not fail the run — `computeProcessExit` in `src/file-contract/report/quality-report.ts` returns 0.
- An errored mutation still exits 3.
- A count above the stored count exits at least 1.

The reasoning behind each code is in [the mutation exit-code decision](docs/adr/0001-mutation-exit-codes.md).

## Develop

`bun run vet` runs the eight repository checks: `fmt`, `audit`, `typecheck`, `lint`, `test:coverage`, `stepdown` (check mode), `crap4ts`, `deslop`. The `lint` check runs the rule-validator oxlint pack. `fmt` runs first because it edits sources. `crap4ts` waits for `test:coverage` to write `coverage/lcov.info`. The other checks overlap; the first failure cancels checks still running and skips checks that never started.

On a TTY, vet redraws one row per check with a status glyph and elapsed time. With `CI=1` or `TERM=dumb`, it prints one stream line per transition instead. `--quiet` stays silent on success and prints captured output only for a failing step. `NO_COLOR` disables color without changing the display mode. A failed step prints its rule, command, fix, and a rerun command, then vet exits with that step's code. The `audit` step runs `bun audit` and needs network access. Mutation testing is not a vet step; run it ad hoc with `bun run self-gate`, which runs `bun src/index.ts` from this checkout, not the copy installed from npm.

## Troubleshooting

| Symptom                          | Fix                                                                                                                                                  |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--scan` prints sites but exit 0 | That is expected: 0 means the list was printed. Omit `--scan` and pass the file to actually run tests.                                               |
| Mutations time out               | Raise `--timeout-factor` (default 2) so slow suites have more room relative to the baseline duration.                                                |
| Exit 4                           | A restore failed. Stop and check the source file on disk before rerunning; do not treat the run as passing.                                          |
| Exit 1 on a baseline-gated run   | The survivor count for that file exceeded the stored count, or no baseline was found. Check `.quality/mutate4ts-baseline.json` or pass `--baseline`. |
| Too many mutations to read       | Use `--lines` to scope the run, or `--verbose` only when investigating a specific site.                                                              |

## Limitations

- TypeScript-focused; the operator set is small and deliberate (four families).
- With `bun test`, each mutant runs only the test files that cover its lines, in parallel worker copies. Mutants with no coverage are reported as survived and marked `(no coverage)`. Other test commands still run in full. Results and the coverage index are cached outside the repo, in `$XDG_CACHE_HOME/mutate4ts/<project hash>` (or `~/.cache/mutate4ts/<project hash>`); `--no-cache` forces a cold run. A mutation run writes nothing into the repo.
- A `+` with a string or template operand is skipped to avoid meaningless mutations.
- Test commands that call git, such as `bun test --changed`, fail in worker sandboxes because `.git` is not copied. Use a test command that does not depend on git.
- Killed and timed-out mutations both map to 0; a timeout is treated as killed in the reported score.
- Published to the public npm registry as `@graffhyrum/mutate4ts`.

## FAQ

**What does a survivor mean?** The mutated code still passed your tests — a fault your suite did not detect.

**Why does `--scan` exit 0?** It only lists sites; 0 means the scan succeeded, not that anything was killed.

**Which operators are supported?** Binary swaps, unary prefix removal, literal swaps (`true`/`false`, `0`/`1`), and null-return. Details are in [Mutation operators](#mutation-operators).

**Can I use a test runner other than Bun?** Yes. `--test-command` replaces the default `bun test`.

**What does `--timeout-factor` do?** It multiplies the measured duration of the selected tests to decide when a mutated run has timed out. Default is 2.

**How are runs kept fast?** With `bun test`, mutate4ts collects coverage once (and caches that index), then runs each mutant against only the test files that cover the changed lines. `--concurrency` sets the parallel workers (default: CPU count). Worker count is capped by measured free memory and the measured footprint of a test process, and the run pauses if memory runs low. Mutants are applied to worker copies, so your source tree is never changed.

**Does a run change any file in my repo?** No. Each worker gets its own copy under `/tmp`, mutants are written and restored inside that copy, and both caches live in the OS cache directory outside the project. Other agents can keep working while a run is in progress.

**What is a `(no coverage)` survivor?** A mutant on a line that no selected test executed. It is counted as survived without running tests, so it fails a gate the same way any other survivor does.

**Why would I use `--no-cache`?** To force a cold run, for example in CI or before publishing. Saved results and the coverage index live in the OS cache directory outside the repo. Results are reused only when the source, covering tests, command, and timeout factor are unchanged. The coverage index hashes project files with source, config, and data extensions (`.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`, `.json`, `.toml`, `.yaml`, `.yml`, `.txt`, `.csv`, `.xml`) plus `.env` and `.env.*`. It excludes `node_modules`, `dist`, `coverage`, other hidden paths, and other extensions. Edits to excluded files do not invalidate it. Pass `--no-cache` to force recollection. Timeouts and errors are never cached.

**How do I stop failing on survivors I already know about?** Seed `.quality/mutate4ts-baseline.json` (or pass `--baseline`); a count at or under the stored count does not fail. Errored mutations still exit 3.

**Why is exit 130 special?** It is the interrupt code, kept distinct from test results.

## About Contributions

Issues and pull requests are welcome.
