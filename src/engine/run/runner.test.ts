import { test, expect, describe } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isMissingProcess,
  killActiveProcesses,
  killProcessGroup,
  runTest,
  runTestCommand,
  runTestCommandAsync,
  withTimeout,
} from "./runner.ts";
import { bailCommand } from "../speed/bun-args.ts";

describe("runTestCommand", () => {
  test("a successful command exits 0", () => {
    const result = runTestCommand(["echo", "hello"], 5000);
    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
  });

  test("a command's stdout and stderr are captured", () => {
    const result = runTestCommand(["sh", "-c", "printf out; printf err >&2"], 5000);
    expect(result.stdout).toBe("out");
    expect(result.stderr).toBe("err");
  });

  test("a failing command exits non-zero", () => {
    const result = runTestCommand(["false"], 5000);
    expect(result.exitCode).not.toBe(0);
    expect(result.timedOut).toBe(false);
  });

  test("a timeout kills the command's child processes", () => {
    const marker = join(tmpdir(), `mutate4ts-child-${process.pid}.txt`);
    const result = runTestCommand(["sh", "-c", `sleep 30 & echo $! > ${marker}; wait`], 120);
    expect(result.timedOut).toBe(true);
    const pid = Number(readFileSync(marker, "utf8"));
    // SIGKILL is delivered asynchronously; poll briefly, then reap if it is still up.
    const died = waitUntilDead(pid, 100);
    if (isAlive(pid)) process.kill(pid, "SIGKILL");
    expect(died).toBe(true);
  });
});

describe("runTestCommandAsync", () => {
  test("two commands run in parallel", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m4t-parallel-"));
    const first = join(dir, "first");
    const second = join(dir, "second");
    try {
      const results = await Promise.all([
        runTestCommandAsync(
          ["sh", "-c", `touch ${first}; while [ ! -f ${second} ]; do sleep 0.01; done`],
          5000,
        ),
        runTestCommandAsync(
          ["sh", "-c", `touch ${second}; while [ ! -f ${first} ]; do sleep 0.01; done`],
          5000,
        ),
      ]);
      expect(results.map((result) => result.exitCode)).toEqual([0, 0]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a timeout kills the command's child processes", async () => {
    const marker = join(tmpdir(), `mutate4ts-async-child-${process.pid}.txt`);
    const result = await runTestCommandAsync(
      ["sh", "-c", `sleep 30 & echo $! > ${marker}; wait`],
      120,
    );
    expect(result.timedOut).toBe(true);
    const pid = Number(readFileSync(marker, "utf8"));
    const died = waitUntilDead(pid, 100);
    if (isAlive(pid)) process.kill(pid, "SIGKILL");
    expect(died).toBe(true);
  });
});

describe("bailCommand", () => {
  test("injects bail and keeps caller flags and positionals", () => {
    expect(bailCommand(["bun", "test", "--timeout", "5000", "src/a.test.ts"])).toEqual([
      "bun",
      "test",
      "--bail=1",
      "--timeout",
      "5000",
      "src/a.test.ts",
    ]);
  });

  test("replaces a paired bail flag", () => {
    expect(bailCommand(["bun", "test", "--bail", "3", "src"])).toEqual([
      "bun",
      "test",
      "--bail=1",
      "src",
    ]);
  });

  test("leaves non-bun commands alone", () => {
    expect(bailCommand(["sh", "-c", "echo hi"])).toEqual(["sh", "-c", "echo hi"]);
    expect(bailCommand(["cargo", "test"])).toEqual(["cargo", "test"]);
  });

  test("keeps tokens after -- unchanged", () => {
    expect(bailCommand(["bun", "test", "--bail", "3", "--", "--bail"])).toEqual([
      "bun",
      "test",
      "--bail=1",
      "--",
      "--bail",
    ]);
  });
});

describe("withTimeout", () => {
  test("a rejected source resolves to undefined", async () => {
    expect(await withTimeout(Promise.reject(new Error("boom")), 100)).toBeUndefined();
  });
});

describe("runTest", () => {
  test("an abort signal stops the running process", async () => {
    const controller = new AbortController();
    const promise = runTest({
      command: [process.execPath, "-e", "setTimeout(() => {}, 5000)"],
      timeoutMs: 5000,
      cwd: tmpdir(),
      signal: controller.signal,
    });
    controller.abort();
    const result = await promise;
    expect(result.exitCode).not.toBe(0);
  });

  test("killActiveProcesses stops a live process group", async () => {
    const markerDir = mkdtempSync(join(tmpdir(), "mutate4ts-active-"));
    const marker = join(markerDir, "pid.txt");
    try {
      const promise = runTest({
        command: ["sh", "-c", `sleep 30 & echo $! > ${marker}; wait`],
        timeoutMs: 5000,
        cwd: tmpdir(),
      });
      let child = 0;
      for (let i = 0; i < 100; i++) {
        try {
          const parsed = Number(readFileSync(marker, "utf8"));
          if (Number.isInteger(parsed) && parsed > 0) {
            child = parsed;
            break;
          }
        } catch {
          // The shell has not written the PID yet.
        }
        await Bun.sleep(10);
      }
      killActiveProcesses();
      const result = await promise;
      expect(child).toBeGreaterThan(0);
      expect(result.timedOut).toBe(false);
      expect(result.exitCode).not.toBe(0);
      expect(waitUntilDead(child, 200)).toBe(true);
    } finally {
      killActiveProcesses();
      rmSync(markerDir, { recursive: true, force: true });
    }
  });
});

describe("process group cleanup", () => {
  test("isMissingProcess recognizes only ESRCH errors", () => {
    expect(isMissingProcess(Object.assign(new Error("gone"), { code: "ESRCH" }))).toBe(true);
    expect(isMissingProcess(Object.assign(new Error("denied"), { code: "EPERM" }))).toBe(false);
    expect(isMissingProcess("gone")).toBe(false);
  });

  test("killProcessGroup ignores a missing group and propagates other failures", () => {
    expect(() => killProcessGroup(42, () => true)).not.toThrow();
    expect(() =>
      killProcessGroup(42, () => {
        throw new Error("denied");
      }),
    ).toThrow("denied");
  });
});

function waitUntilDead(pid: number, budgetMs: number): boolean {
  const start = performance.now();
  while (performance.now() - start < budgetMs) {
    if (!isAlive(pid)) return true;
    Bun.sleepSync(5);
  }
  return !isAlive(pid);
}

function isAlive(pid: number): boolean {
  const state = processState(pid);
  if (state === "Z" || state === "X") return false;
  if (state !== undefined) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function processState(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const close = stat.lastIndexOf(")");
    if (close === -1) return undefined;
    const state = stat.slice(close + 2).split(" ", 1)[0];
    return state === undefined || state.length === 0 ? undefined : state;
  } catch {
    return undefined;
  }
}
