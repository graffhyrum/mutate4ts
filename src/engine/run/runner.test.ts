import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isMissingProcess,
  killProcessGroup,
  runTestCommand,
  runTestCommandAsync,
} from "./runner.ts";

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
    const started = performance.now();
    const results = await Promise.all([
      runTestCommandAsync(["sleep", "0.1"], 5000),
      runTestCommandAsync(["sleep", "0.1"], 5000),
    ]);
    expect(results.map((result) => result.exitCode)).toEqual([0, 0]);
    expect(performance.now() - started).toBeLessThan(200);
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

describe("process group cleanup", () => {
  test("isMissingProcess recognizes only ESRCH errors", () => {
    expect(isMissingProcess(Object.assign(new Error("gone"), { code: "ESRCH" }))).toBe(true);
    expect(isMissingProcess(Object.assign(new Error("denied"), { code: "EPERM" }))).toBe(false);
    expect(isMissingProcess("gone")).toBe(false);
  });

  test("killProcessGroup ignores a missing group and propagates other failures", () => {
    const original = process.kill;
    try {
      process.kill = () => true;
      killProcessGroup(42);
      process.kill = () => {
        throw new Error("denied");
      };
      expect(() => killProcessGroup(42)).toThrow("denied");
    } finally {
      process.kill = original;
    }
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
