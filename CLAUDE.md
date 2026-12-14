# CLAUDE.md

Agent instructions for this repository live in [AGENTS.md](AGENTS.md). Read that file before editing.

`bun run vet` is the canonical gate, in this order: `fmt`, `audit`, `typecheck`, `lint`, `test:coverage`, `stepdown` (check mode), `rule-validator`, `crap4ts`, `deslop`, and the local `mutate4ts` self-gate (`bun src/index.ts` on `src/`, via `scripts/self-gate.ts`). Every step runs. Scripts stay Bun and TypeScript only.

Bun 1.4.5 is the runtime. Coverage threshold in `bunfig.toml` is 0.95. Use `arktype` at system boundaries, not raw `JSON.parse`.
