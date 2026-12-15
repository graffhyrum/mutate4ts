Efficiency improvement opportunities

1. Consolidate mutation test files (biggest win)

binary, unary, literal, and null-return each import parseSourceFile + findAllMutations and have the same ~120ms fixed overhead. Merging them into a
single mutations.test.ts eliminates 3 × ~120ms = ~360ms on individual runs, and likely much more at the suite level where isolation multiplies the
cost.

2. Share SourceFile instances within a describe block

binary.test.ts calls parseSourceFile 18 times — once per test, each with a distinct short snippet. Most test a single-operator snippet in
isolation. Where the snippet is the same logical file (e.g., testing multiple mutations on the same expression), a beforeAll-scoped parse would
collapse repeated parses into one.

3. runner.test.ts timeout test is irreducible but bounded

The sleep 10 test uses a 100ms timeout — already at the floor. No optimization available here, but it's correctly bounded.

4. 66ms/test on unary.test.ts

2 tests, 132ms — entirely fixed overhead. Merging into a consolidated mutations file (point 1) resolves this automatically.

---

Status

Point 1 is done. The four files were merged into src/mutations/mutations.test.ts in commit e92b4ce, with every assertion unchanged. Points 2–4
remain open ideas; point 4 is resolved by the same merge.
