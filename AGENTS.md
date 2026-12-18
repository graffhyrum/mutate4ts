# AGENTS.md

`@graffhyrum/mutate4ts` is a Bun and TypeScript mutation-testing CLI.

- Runtime is Bun, not Node: use `Bun.file`, `Bun.spawn`, and `bun:sqlite` instead of Node equivalents when replacing file I/O.
- The CLI flags, exit codes, and report shape are contracts. `README.md` documents them; `docs/adr/0001-mutation-exit-codes.md` records why.
- Never weaken a gate: no lowered thresholds, skipped steps, or suppressed `bun audit` output.
- `bun run vet` is the quality gate, declared in `quality-gate/vet.ts`. Mutation testing runs ad hoc with `bun run self-gate`.
