import { expect, spyOn, test } from "bun:test";
import { main, runStep } from "../../scripts/vet.ts";
import { capture, stream } from "../../scripts/gate/capture.ts";
import { runCommandStep } from "../../vet/command-step.ts";
import { StreamCapture, StreamCaptureResult } from "../../vet/stream-capture.ts";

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

test("runCommandStep captures output, streams live, and honors an abort", async () => {
  const quiet = await runCommandStep(["bun", "-e", "process.stdout.write('hidden')"]);
  expect(quiet.kind).toBe("passed");
  const live = await runCommandStep(["bun", "-e", "process.exit(0)"], { live: true });
  expect(live.kind).toBe("passed");
  const failed = await runCommandStep([
    "bun",
    "-e",
    "process.stderr.write('bad'); process.exit(9)",
  ]);
  expect(failed).toMatchObject({ kind: "failed", exitCode: 9, stderr: "bad" });
  const controller = new AbortController();
  controller.abort();
  const cancelled = await runCommandStep(["bun", "-e", ""], { signal: controller.signal });
  expect(cancelled.kind).toBe("cancelled");
});

test("runCommandStep reports spawn errors, live failures, and cancellation", async () => {
  const missing = await runCommandStep(["mutate4ts-missing-executable"]);
  expect(missing.kind).toBe("failed");
  expect(missing.spawnError).toBeDefined();
  const live = await runCommandStep(["bun", "-e", "process.exit(6)"], { live: true });
  expect(live.kind).toBe("failed");
  const controller = new AbortController();
  const running = runCommandStep(
    ["bun", "-e", "process.on('SIGTERM', () => {}); setTimeout(() => {}, 5000)"],
    { signal: controller.signal, killTimeoutMs: 1 },
  );
  await Bun.sleep(20);
  controller.abort();
  expect((await running).kind).toBe("cancelled");
});

test("runCommandStep handles an empty PATH and a null kill timeout", async () => {
  const ok = await runCommandStep([process.execPath, "-e", "process.exit(0)"], {
    env: { PATH: "" },
  });
  expect(ok.kind).toBe("passed");
  const controller = new AbortController();
  const running = runCommandStep(["bun", "-e", "setTimeout(() => {}, 5000)"], {
    signal: controller.signal,
    killTimeoutMs: null,
  });
  await Bun.sleep(10);
  controller.abort();
  expect((await running).kind).toBe("cancelled");
});

test("runCommandStep reports capture errors and failed process-group signals", async () => {
  const wait = spyOn(StreamCapture.prototype, "wait").mockImplementationOnce(async () =>
    StreamCaptureResult.errorResult("partial", new Error("capture failed")),
  );
  const failed = await runCommandStep(["bun", "-e", "process.exit(0)"]);
  expect(failed.kind).toBe("failed");
  expect(failed.stdout).toBe("partial");
  wait.mockRestore();

  const liveController = new AbortController();
  const liveRunning = runCommandStep(["bun", "-e", "setTimeout(() => {}, 5000)"], {
    live: true,
    signal: liveController.signal,
  });
  await Bun.sleep(10);
  liveController.abort();
  expect((await liveRunning).kind).toBe("cancelled");

  const kill = spyOn(process, "kill").mockImplementationOnce(() => {
    throw new Error("no process group");
  });
  const controller = new AbortController();
  const running = runCommandStep(["bun", "-e", "setTimeout(() => {}, 5000)"], {
    signal: controller.signal,
    killTimeoutMs: null,
  });
  await Bun.sleep(10);
  controller.abort();
  expect((await running).kind).toBe("cancelled");
  kill.mockRestore();
});

test("vet main runs and runStep captures self-gate output", async () => {
  expect(await main(["bun", "vet.ts", "--help"])).toBe(0);
  expect(await main(["bun", "vet.ts", "--nope"])).toBe(2);
  const controller = new AbortController();
  expect((await runStep("audit", ["bun", "-e", "process.exit(0)"], controller.signal)).kind).toBe(
    "passed",
  );
  const failed = await runStep(
    "mutate4ts",
    ["bun", "-e", "process.stderr.write('captured'); process.exit(7)"],
    controller.signal,
  );
  expect(failed.kind).toBe("failed");
  expect(failed.stderr).toBe("captured");
});
