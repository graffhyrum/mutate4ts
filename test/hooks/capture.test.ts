import { expect, test } from "bun:test";
import { capture, stream } from "../../scripts/gate/capture.ts";
import { execute } from "../../scripts/vet.ts";

test("capture returns piped output and the exit code", async () => {
  const ok = await capture([
    "bun",
    "-e",
    "process.stdout.write('out'); process.stderr.write('err')",
  ]);
  expect(ok.exitCode).toBe(0);
  expect(ok.stdout).toBe("out");
  expect(ok.stderr).toBe("err");
  const failed = await capture(["bun", "-e", "process.exit(4)"]);
  expect(failed.exitCode).toBe(4);
  expect(failed.stdout).toBe("");
});

test("capture reports a missing executable as exit 127", async () => {
  const missing = await capture(["mutate4ts-missing-executable"]);
  expect(missing.exitCode).toBe(127);
  expect(missing.stderr.length).toBeGreaterThan(0);
  expect(missing.stdout).toBe("");
});

test("stream inherits a live command and reports a missing one", async () => {
  expect(await stream(["bun", "-e", "process.exit(0)"], { live: true })).toBe(0);
  expect(await stream(["bun", "-e", "process.exit(6)"], { live: true })).toBe(6);
  expect(await stream(["mutate4ts-missing-executable"], { live: true })).toBe(127);
});

test("execute captures a quiet command and wraps a live exit code", async () => {
  const quiet = await execute(["bun", "-e", "process.stdout.write('hidden')"], false);
  expect(quiet.exitCode).toBe(0);
  expect(quiet.stdout).toBe("hidden");
  const live = await execute(["bun", "-e", "process.exit(0)"], true);
  expect(live.exitCode).toBe(0);
  expect(live.stdout).toBe("");
  expect(live.stderr).toBe("");
});
