import { expect, spyOn, test, describe } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { main, runStep } from "../../scripts/vet.ts";
import { capture, stream } from "../../scripts/gate/capture.ts";
import { runCommandStep } from "../../vet/command-step.ts";
import { StreamCapture, StreamCaptureResult } from "../../vet/stream-capture.ts";

describe("capture", () => {
  test("returns piped stdout and stderr with exit 0", async () => {
    const result = await capture([
      "bun",
      "-e",
      "process.stdout.write('out'); process.stderr.write('err')",
    ]);
    expect(result).toMatchObject({ exitCode: 0, stdout: "out", stderr: "err" });
  });

  test("reports a failing exit code with its output", async () => {
    const result = await capture(["bun", "-e", "process.stdout.write('partial'); process.exit(4)"]);
    expect(result).toMatchObject({ exitCode: 4, stdout: "partial", stderr: "" });
  });

  test("reports a missing executable as exit 127", async () => {
    const result = await capture(["mutate4ts-missing-executable"]);
    expect(result).toMatchObject({ exitCode: 127, stdout: "" });
    expect(result.stderr).toEqual(expect.stringMatching(/.+/));
  });
});

describe("stream", () => {
  test("returns 0 for a live command that succeeds", async () => {
    expect(await stream(["bun", "-e", "process.exit(0)"], { live: true })).toBe(0);
  });

  test("returns the exit code of a live command that fails", async () => {
    expect(await stream(["bun", "-e", "process.exit(6)"], { live: true })).toBe(6);
  });

  test("returns 127 for a missing live command", async () => {
    expect(await stream(["mutate4ts-missing-executable"], { live: true })).toBe(127);
  });
});

describe("runCommandStep", () => {
  test("captured output of a passing command is passed", async () => {
    expect(await runCommandStep(["bun", "-e", "process.stdout.write('hidden')"])).toMatchObject({
      kind: "passed",
      exitCode: 0,
      stdout: "",
      stderr: "",
    });
  });

  test("live output of a passing command is passed", async () => {
    expect(await runCommandStep(["bun", "-e", "process.exit(0)"], { live: true })).toMatchObject({
      kind: "passed",
      exitCode: 0,
    });
  });

  test("a failing command keeps its stderr and exit code", async () => {
    expect(
      await runCommandStep(["bun", "-e", "process.stderr.write('bad'); process.exit(9)"]),
    ).toMatchObject({ kind: "failed", exitCode: 9, stdout: "", stderr: "bad" });
  });

  test("a live failing command keeps its exit code", async () => {
    expect(await runCommandStep(["bun", "-e", "process.exit(6)"], { live: true })).toMatchObject({
      kind: "failed",
      exitCode: 6,
    });
  });

  test("an already aborted signal cancels without spawning", async () => {
    const controller = new AbortController();
    controller.abort();
    expect(await runCommandStep(["bun", "-e", ""], { signal: controller.signal })).toMatchObject({
      kind: "cancelled",
    });
  });

  test("a missing executable fails with a spawn error", async () => {
    expect(await runCommandStep(["mutate4ts-missing-executable"])).toMatchObject({
      kind: "failed",
      exitCode: 127,
      spawnError: expect.stringMatching(/.+/),
    });
  });

  test("an aborted command is cancelled", async () => {
    const controller = new AbortController();
    const running = runCommandStep(["bun", "-e", "setTimeout(() => {}, 5000)"], {
      signal: controller.signal,
      killTimeoutMs: 1,
    });
    await Bun.sleep(10);
    controller.abort();
    expect(await running).toMatchObject({ kind: "cancelled" });
  });

  test("a command that ignores SIGTERM is killed after the timeout", async () => {
    const controller = new AbortController();
    const marker = join(tmpdir(), `mutate4ts-escalation-${process.pid}-${Date.now()}.txt`);
    try {
      const running = runCommandStep(
        [
          process.execPath,
          "-e",
          `process.on('SIGTERM', () => {}); require('fs').writeFileSync(${JSON.stringify(marker)}, 'ready'); setTimeout(() => {}, 5000)`,
        ],
        { signal: controller.signal, killTimeoutMs: 50 },
      );
      for (let i = 0; i < 100 && !existsSync(marker); i++) await Bun.sleep(10);
      expect(existsSync(marker)).toBe(true);
      const abortedAt = performance.now();
      controller.abort();
      expect(await running).toMatchObject({ kind: "cancelled" });
      expect(performance.now() - abortedAt).toBeLessThan(2000);
    } finally {
      rmSync(marker, { force: true });
    }
  });

  test("a surviving descendant is stopped in live and captured mode", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mutate4ts-group-"));
    const script = join(dir, "descendant.sh");
    const marker = join(dir, "survived");
    try {
      await Bun.write(script, `trap '' TERM; sleep 1; touch ${marker}\n`);
      chmodSync(script, 0o755);
      for (const live of [true, false]) {
        const controller = new AbortController();
        const running = runCommandStep(["sh", "-c", `${script} & sleep 0.2; exit 0`], {
          signal: controller.signal,
          live,
          killTimeoutMs: 100,
        });
        await Bun.sleep(20);
        controller.abort();
        expect((await running).kind).toBe("cancelled");
        expect(existsSync(marker)).toBe(false);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an empty PATH still runs an absolute executable", async () => {
    expect(
      await runCommandStep([process.execPath, "-e", "process.exit(0)"], { env: { PATH: "" } }),
    ).toMatchObject({ kind: "passed", exitCode: 0 });
  });

  test("a null kill timeout still cancels", async () => {
    const controller = new AbortController();
    const running = runCommandStep(["bun", "-e", "setTimeout(() => {}, 5000)"], {
      signal: controller.signal,
      killTimeoutMs: null,
    });
    await Bun.sleep(10);
    controller.abort();
    expect(await running).toMatchObject({ kind: "cancelled" });
  });

  test("a capture error keeps the partial output", async () => {
    const wait = spyOn(StreamCapture.prototype, "wait").mockImplementationOnce(async () =>
      StreamCaptureResult.errorResult("partial", new Error("capture failed")),
    );
    try {
      const result = await runCommandStep(["bun", "-e", "process.exit(0)"]);
      expect(result).toMatchObject({
        kind: "failed",
        stdout: "partial",
        stderr: "capture failed\n",
      });
    } finally {
      wait.mockRestore();
    }
  });

  test("a reader failure keeps captured stderr", async () => {
    const wait = spyOn(StreamCapture.prototype, "wait").mockImplementationOnce(async () =>
      StreamCaptureResult.errorResult("partial", new Error("capture failed")),
    );
    try {
      const result = await runCommandStep(["bun", "-e", "process.stderr.write('diagnostic')"]);
      expect(result.kind).toBe("failed");
      expect(result.stderr).toContain("diagnostic");
      expect(result.stderr).toContain("capture failed");
    } finally {
      wait.mockRestore();
    }
  });

  test("two reader failures fail the command", async () => {
    const wait = spyOn(StreamCapture.prototype, "wait").mockImplementation(async () =>
      StreamCaptureResult.errorResult("partial", new Error("capture failed")),
    );
    try {
      expect(await runCommandStep(["bun", "-e", "process.exit(0)"])).toMatchObject({
        kind: "failed",
      });
    } finally {
      wait.mockRestore();
    }
  });

  test("an aborted live command is cancelled", async () => {
    const controller = new AbortController();
    const running = runCommandStep(["bun", "-e", "setTimeout(() => {}, 5000)"], {
      live: true,
      signal: controller.signal,
    });
    await Bun.sleep(10);
    controller.abort();
    expect(await running).toMatchObject({ kind: "cancelled" });
  });

  test("a failed process-group signal still cancels", async () => {
    const kill = spyOn(process, "kill").mockImplementationOnce(() => {
      throw new Error("no process group");
    });
    try {
      const controller = new AbortController();
      const running = runCommandStep(["bun", "-e", "setTimeout(() => {}, 5000)"], {
        signal: controller.signal,
        killTimeoutMs: null,
      });
      await Bun.sleep(10);
      controller.abort();
      expect(await running).toMatchObject({ kind: "cancelled" });
    } finally {
      kill.mockRestore();
    }
  });
});

describe("main", () => {
  test("prints help without running gates", async () => {
    const captured = collectText();
    expect(await main(["bun", "vet.ts", "--help"], captured.writeOut, captured.writeErr)).toBe(0);
    expect(captured.out.join("")).toBe(
      `Usage: bun run vet [--quiet]\n\nRun the quality gates, overlapping independent checks.\n\n      --quiet   Print output only from a gate that fails\n  -h, --help    Show this help\n`,
    );
    expect(captured.err).toEqual([]);
  });

  test("rejects an unknown argument", async () => {
    const captured = collectText();
    expect(await main(["bun", "vet.ts", "--nope"], captured.writeOut, captured.writeErr)).toBe(2);
    expect(captured.err.join("")).toBe("vet: unknown argument --nope\n");
    expect(captured.out).toEqual([]);
  });
});

describe("runStep", () => {
  test("captures a passing command's outcome", async () => {
    const controller = new AbortController();
    expect(
      await runStep("audit", ["bun", "-e", "process.exit(0)"], controller.signal),
    ).toMatchObject({ kind: "passed", exitCode: 0 });
  });

  test("captures a failing command's stderr", async () => {
    const controller = new AbortController();
    expect(
      await runStep(
        "deslop",
        ["bun", "-e", "process.stderr.write('captured'); process.exit(7)"],
        controller.signal,
      ),
    ).toMatchObject({ kind: "failed", exitCode: 7, stderr: "captured" });
  });
});

function collectText() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    writeOut: (text: string) => {
      out.push(text);
    },
    writeErr: (text: string) => {
      err.push(text);
    },
  };
}
