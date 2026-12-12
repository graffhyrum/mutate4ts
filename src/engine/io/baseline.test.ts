import { test, expect } from "bun:test";
import { Effect } from "effect";
import { runBaseline } from "./baseline.ts";

test("a passing command gives its duration", async () => {
  const spun = performance.now();
  while (performance.now() - spun < 300) {
    // A null or added timestamp is the process age, which now exceeds this spin.
  }
  const before = performance.now();
  const result = await Effect.runPromise(runBaseline(["true"]));
  const elapsed = performance.now() - before;
  expect(result.durationMs).toBeGreaterThanOrEqual(0);
  // The bound is the command's own window, not a fixed wall-clock limit.
  expect(result.durationMs).toBeLessThanOrEqual(elapsed + 50);
});

test("a failing command fails with BaselineFailedError and its exit code", async () => {
  const failure = await Effect.runPromise(Effect.flip(runBaseline(["false"])));
  expect(failure._tag).toBe("BaselineFailedError");
  expect(failure).toMatchObject({ exitCode: 1 });
});

test("a command that cannot be spawned fails with SpawnError naming the command", async () => {
  const failure = await Effect.runPromise(
    Effect.flip(runBaseline(["mutate4ts-no-such-binary", "x"])),
  );
  expect(failure._tag).toBe("SpawnError");
  expect(failure.message).toContain("could not run mutate4ts-no-such-binary x");
});
