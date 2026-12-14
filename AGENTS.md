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

`scripts/vet.ts` runs these steps in order. Every step runs. A non-zero exit stops the gate and prints that step's output.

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

## Pre-commit

`bun install` sets `core.hooksPath` to `.githooks`. `.githooks/pre-commit` is a Bun script (`#!/usr/bin/env bun`), not a shell hook. It runs `scripts/pre-commit.ts`, which reads staged paths from `file-selector --staged` and passes that list with `--files-from` to `stepdown-rule analyze` and `rule-validator`. The local `bun src/index.ts` check gets the staged non-test files under `src/` and the same unit-test oracle as `scripts/self-gate.ts`. An empty source list exits 0 and does not invoke those gates, because an empty `--files-from` is a full scan. CI runs the full 10-step vet.

## Toolchain

- **Coverage**: `bunfig.toml` sets a 0.95 threshold (funcs and lines). Only `.cursor/hooks/vet-stop.ts` (process I/O) is ignored there; `test/vet-stop.test.ts` tests it by spawning it. The pure logic in `.cursor/hooks/vet-stop-lib.ts` is counted.
- **Agent hook**: `.cursor/hooks.json` runs `bun .cursor/hooks/vet-stop.ts` after each agent turn. Env: `MUTATE4TS_VET_CMD` (override command; split on whitespace, quoted arguments are not supported), `MUTATE4TS_VET_TIMEOUT_MS` (positive integer, capped at 2147483647 ms, default 2700000), `MUTATE4TS_VET_SKIP_NO_CODE=1` (skip when no code paths changed), `MUTATE4TS_VET_SCRUB_ENV=1` (redact secrets in output). The host timeout in `.cursor/hooks.json` is 2760 seconds, one minute past that default, so a timed-out vet can still emit its follow-up. Stdin over 1 MiB, not JSON, or not a stop payload is logged and the gate still runs.
- **Formatter**: `bun fmt` (Bun 1.4.5), config in `.oxfmtrc.json`.
- **Typecheck**: `bun check`. The `typescript` dependency stays for the compiler API.
- **Linter**: `oxlint` with type-aware checks via `oxlint-tsgolint`.
- **Validation**: `arktype` — use `type("string.json.parse").to(schema)` at system boundaries, never raw `JSON.parse`.
- **TypeScript compiler**: `@typescript/native-preview` is an optional peer dependency.
- **Release**: `.github/workflows/publish.yml` runs on `v*` tags and `workflow_dispatch`. It runs `bun run vet`, builds, then `npm publish --provenance --access public` with npm Trusted Publishing (OIDC). There is no `NPM_TOKEN` secret. `.changeset/config.json` sets `"access": "public"`.

## Layout

Source lives in `src/`. Compiled output is `dist/` (gitignored). `scripts/vet.ts` is the quality gate. Do not commit `.grok/`, `.claude/`, or other IDE leftovers; they are gitignored.
