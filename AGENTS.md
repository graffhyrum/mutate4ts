# AGENTS.md

Standalone package `@graffhyrum/mutate4ts` (mutation testing for TypeScript). The public CLI flags, exit codes, and report shape stay as documented in `README.md` and `docs/adr/0001-mutation-exit-codes.md`.

## Commands

Runtime is Bun 1.4.5, not Node. Use `Bun.file`, `Bun.spawn`, and `bun:sqlite` instead of Node equivalents when replacing file I/O.

```sh
bun test                   # run tests
bun test --watch           # watch mode
bun run test:coverage      # AGENT=1 bun test --coverage (lcov + text)
bun run typecheck          # bun check
bun run lint               # oxlint --type-aware
bun run lint:fix           # oxlint --fix --type-aware
bun run fmt                # bun fmt
bun run fmt:check          # bun fmt --check
bun run stepdown           # stepdown-rule analyze (check mode, not fix)
bun run rule-validator     # personal rules
bun run crap4ts            # CRAP score on coverage/lcov.info
bun run deslop             # deslop-please-ts
bun run self-gate          # this repo's local CLI, check mode (not the npm bin)
bun run vet                # the 10-step gate below
bun run build              # bundle dist/index.js and prepend the bun shebang
bun run pre-commit         # file-selector staged list, then --files-from gates
```

Single test file: `bun test src/path/to/file.test.ts`

## 10-step `bun run vet`

`scripts/vet.ts` declares all ten steps. `fmt` is a serial prepare step because it edits sources; `crap4ts` waits for `test:coverage` to write `coverage/lcov.info`; the self-gate runs last so a slow check never blocks the faster ones. The other checks overlap. A failure cancels in-flight checks, skips checks that never started, and exits with the failing step's code. `--help` prints usage and exits 0. `--quiet` hides per-step progress; a failing step still prints its output. The self-gate output is captured, so vet prints nothing on success and a bounded block on failure. The reporter, gate runner, step graph, and command capture live in `vet/`; tests for them live in `test/hooks/vet.test.ts` and `test/hooks/capture.test.ts`.

1. `bun fmt` (oxfmt via `bun fmt`)
2. `bun audit`
3. `bun check`
4. `bun lint --type-aware` (`oxlint --type-aware`)
5. `AGENT=1 bun test --coverage` (writes `coverage/lcov.info`; `bunfig.toml` threshold is 0.95 funcs and lines)
6. `stepdown-rule analyze` (`@graffhyrum/stepdown-rule`) in check mode
7. `rule-validator` (`@graffhyrum/rule-validator`)
8. `crap4ts` (`@graffhyrum/crap4ts`) on the lcov from step 5
9. `deslop-please-ts` (`@graffhyrum/deslop-please-ts`)
10. Self-gate: `scripts/self-gate.ts` runs `bun src/index.ts` (this checkout, check mode, not the npm package) on every non-test file under `src/`, with `bun test src/cli src/engine src/file-contract src/mutations` as the oracle

`package.json` scripts are Bun and TypeScript only. Do not add bash, sh, grep, xargs, or Python scripts. Do not weaken the coverage threshold, skip a step, or suppress `bun audit`.

`bun audit` needs network and fails on any new advisory.

## Hooks

`prepare` runs `scripts/setup-hooks.ts`. It sets `core.hooksPath` to `.githooks` when this directory is the git root, and exits 0 without writing config otherwise (a dependency install, or any checkout that is not the toplevel).

`.githooks/pre-commit` runs `scripts/pre-commit.ts`. The script rejects a staged path that also has unstaged edits, asks `@graffhyrum/file-selector --staged` for the index paths, and exits 0 when that list is empty. Otherwise it runs file-scoped `bun fmt --check`, `oxlint --type-aware`, `stepdown-rule analyze`, and `rule-validator`. An empty source list does not start those last two: an empty `--files-from` is a full scan.

`.githooks/pre-push` runs on every branch. `.githooks/pre-merge-commit` runs on a merge commit. Both run the full `bun run vet`.

Each of those hook runs appends one JSON line to gitignored `.vet-metrics.jsonl` with `timestamp`, `hook`, `durationMs`, and `exitCode`. Pre-commit also records `fileCount` and `failedStep`.

## Toolchain

- **Coverage**: `bunfig.toml` sets a 0.95 threshold (funcs and lines). Test files are skipped. Do not lower the threshold or add an ignore pattern.
- **Agent hook**: `.cursor/hooks.json` runs `bun run vet --quiet` when an agent stops.
- **Formatter**: `bun fmt` (Bun 1.4.5), config in `.oxfmtrc.json`.
- **Typecheck**: `bun check`. The `typescript` dependency stays for the compiler API.
- **Linter**: `oxlint` with type-aware checks via `oxlint-tsgolint`.
- **Validation**: `arktype` — use `type("string.json.parse").to(schema)` at system boundaries, never raw `JSON.parse`.
- **TypeScript compiler**: `@typescript/native-preview` is an optional peer dependency.
- **Release**: `.github/workflows/publish.yml` runs on `v*` tags and `workflow_dispatch`. It checks out with `actions/checkout@v6` (`persist-credentials: false`), installs Bun canary and Node 26, runs `bun install --frozen-lockfile && bun run vet`, builds `dist/`, then `npm publish --provenance --access public` (OIDC; no `NPM_TOKEN`, no npm version pin). On a `v*` tag it creates a GitHub release with `gh release create` when one does not already exist. `.changeset/config.json` sets `"access": "public"`.

## Layout

Source lives in `src/`. Compiled output is `dist/` (gitignored). `scripts/vet.ts` is the quality gate. Do not commit `.grok/`, `.claude/`, or other IDE leftovers; they are gitignored.
