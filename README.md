# mutate4ts

mutate4ts is a mutation testing command-line tool for TypeScript.

A mutation is one edit in a `.ts` or `.tsx` file. mutate4ts applies each mutation, runs your test command, restores the file, and records a status.

You run mutate4ts on a file you already test with a command such as `bun test`. mutate4ts reads no config file. Install the published package with Bun 1.4.5, or clone this repository to work on it.

```bash
bun add -d @graffhyrum/mutate4ts
```

The canonical source is `packages/mutate4ts` in the [ts-quality monorepo](https://github.com/graffhyrum/ts-quality). This repository mirrors that source. Keep changes to the CLI and its tests in the monorepo, then copy them here.

This badge tracks the continuous integration (CI) workflow on the `main` branch.

[![CI](https://github.com/graffhyrum/mutate4ts/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/graffhyrum/mutate4ts/actions/workflows/ci.yml?query=branch%3Amain)

## Install Bun and the dependencies

Install [Bun](https://bun.sh/docs/installation) 1.4.5. Clone the repository and install its dependencies:

```bash
git clone https://github.com/graffhyrum/mutate4ts.git
cd mutate4ts
bun install
```

`bun install` installs the dependency versions recorded in `bun.lock`.

## List mutation sites

From the repository root, list the sites in `test/fixtures/sample.ts`. This command does not run tests:

```bash
bun src/index.ts --scan test/fixtures/sample.ts
```

The first line reports the site count. Each later line prints the path, the line number, the column, and a description. Line numbers start at 1. Columns start at 0.

Without `--scan`, a file with no sites prints `No mutation sites found.` and exits 0. With `--scan`, that file prints `Found 0 mutation sites:` and exits 0.

## Score a temporary file

Run this block from the repository root. It writes a temporary `add` function and a test, then scores that file.

mutate4ts runs the test command in the current directory. The first `cd` moves to the temporary directory so the test command sees those files. The second `cd` returns to the clone.

Run these commands:

```bash
repo="$(pwd)"
demo="$(mktemp -d)"
mkdir -p "$demo/src"
printf '%s\n' \
	'export function add(a: number, b: number): number {' \
	'  return a + b;' \
	'}' > "$demo/src/add.ts"
printf '%s\n' \
	'import { expect, test } from "bun:test";' \
	'import { add } from "./add.ts";' \
	'test("add", () => {' \
	'  expect(add(1, 2)).toBe(3);' \
	'});' > "$demo/src/add.test.ts"
cd "$demo"
bun "$repo/src/index.ts" --test-command "bun test src/add.test.ts" src/add.ts
cd "$repo"
```

Each mutation gets one status:

- `KILLED` means the test command exited non-zero.
- `SURVIVED` means the test command exited 0.
- `TIMEOUT` means the test command reached its timeout.
- `ERROR` means mutate4ts caught an exception for that mutation.

mutate4ts exits 0 and prints:

```text
[1/2] KILLED src/add.ts:2 Replace return value with null
[2/2] KILLED src/add.ts:2 Replace + with -

  KILLED    src/add.ts:2 Replace return value with null
  KILLED    src/add.ts:2 Replace + with -

Mutation Score: 100.0%
  2 killed, 0 survived, 0 timed out, 0 errors
  2 total mutations
```

The first mutation replaces the returned expression `a + b` with `null`. The second replaces `+` with `-`. Both make the test command exit non-zero.

The score is the killed count plus the timed-out count, divided by the mutation count, with one decimal place. The mutation count includes `ERROR`. A timed-out mutation counts as killed.

## Read the flags

`bun src/index.ts --help` prints the usage text and exits 0. The flags are:

- `--files <path>` targets one file. Repeat it for more files. With no file list, mutate4ts runs a full discovery scan.
- `--files-from <path>` reads target paths from a file, or from `-` for stdin.
- `--renames-from <path>` reads baseline rename pairs, one `from<TAB>to` pair per line.
- `--report json` writes a machine-readable quality report to stdout. It cannot be combined with `--scan`.
- `--baseline <path>` reads the baseline. The default is `.quality/mutate4ts-baseline.json`.
- `--update-baseline` shrinks stored counts after a passing run.
- `--seed` creates a baseline from current violations. It needs a full scan with no file list.
- `--scan` lists sites and does not run tests.
- `--test-command` sets the test command. The default is `bun test`. mutate4ts splits the value on spaces and does not parse shell quotes.
- `--lines` keeps sites whose line is one of the numbers you pass. Separate the numbers with commas, such as `--lines 2`.
- `--timeout-factor` sets the multiplier for the per-mutation timeout. The default is `2`, and the value must be greater than 0. The timeout is the greater of the baseline duration multiplied by the factor and 5 seconds. The baseline command has a timeout of 120 seconds.
- `--verbose` prints the original text, the mutated text, and the test output for each site.

## Read the mutation operators

mutate4ts walks the TypeScript syntax tree. It skips type-only nodes, including interfaces and type aliases. The operators are:

- **Binary.** Swaps `+` with `-`, `*` with `/`, `&&` with `||`, `==` with `!=`, `===` with `!==`, `>` with `>=`, and `<` with `<=`. mutate4ts skips `+` when either operand is a string literal or a template literal.
- **Unary.** Removes a prefix `!` or a prefix `-`.
- **Literal.** Swaps `true` with `false`. Swaps a numeric literal written as `0` with `1`, and a numeric literal written as `1` with `0`.
- **Null.** Replaces a returned expression, a variable initializer, or the expression on the right of `=` with `null`. mutate4ts skips an expression that is already `null`, and it skips a `return` with no expression.

The operator code is in [src/mutations](src/mutations).

## Read the exit codes

The process exits with one of these codes:

| Code | When                                                                                                                   |
| ---- | ---------------------------------------------------------------------------------------------------------------------- |
| 0    | Every mutation was killed or timed out. `--scan`, `--help`, and a file with no sites also use this code.               |
| 1    | At least one mutation survived.                                                                                        |
| 2    | A fatal error before scoring: bad arguments, a path that is not `.ts` or `.tsx`, a missing file, or a failed baseline. |
| 3    | The run finished, but at least one mutation errored, for example when the test command could not be spawned.           |
| 4    | mutate4ts could not restore the source file. The file may still hold a mutation.                                       |
| 130  | The process received SIGINT.                                                                                           |

When a run has several results, the process exits with the highest code. The reasons for the codes are in [the mutation exit-code decision](docs/adr/0001-mutation-exit-codes.md).

mutate4ts reads `.quality/mutate4ts-baseline.json` unless you pass `--baseline`. Without that file, the codes above apply. With the file, a survivor count at or under the stored count exits 0. An errored mutation still exits 3. A count above the stored count exits at least 1.

## Work on this repository

`bun run vet` runs the repository checks in this order: `fmt`, `audit`, `typecheck`, `lint`, `test:coverage`, `stepdown` (check mode), `rule-validator`, `crap4ts`, `deslop`, and the local `mutate4ts` self-gate.

Each step prints its name on stderr. When a step fails, vet prints the step name, the exit code, and the step output, then exits with that code. The `audit` step runs `bun audit` and needs network access. The self-gate runs `bun src/index.ts` from this checkout, not the copy installed from npm. It scores every non-test file under `src/` and uses the unit tests as the test command.

Run one script at a time:

- `bun test` runs the tests.
- `bun run test:watch` runs the tests in watch mode.
- `bun run typecheck` runs `bun check`.
- `bun run lint` runs oxlint with type-aware rules.
- `bun run fmt` formats the repository.
- `bun run fmt:check` checks formatting and exits non-zero when a file would change.
- `bun run build` writes `dist/index.js` and prepends `#!/usr/bin/env bun`.

`bun src/index.ts` runs from source.

## Read the license

mutate4ts is released under the [MIT license](LICENSE).

## Report a bug

Open an issue in the [mutate4ts issue tracker](https://github.com/graffhyrum/mutate4ts/issues).
