import { test, expect, describe } from "bun:test";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runTestCommand } from "./runner.ts";

describe("runTestCommand", () => {
  test("captures exit code 0 for successful command", () => {
    const result = runTestCommand(["echo", "hello"], 5000);
    expect(result.exitCode).toBe(0);
    expect(result.timedOut).toBe(false);
  });

  test("captures non-zero exit code for failing command", () => {
    const result = runTestCommand(["false"], 5000);
    expect(result.exitCode).not.toBe(0);
    expect(result.timedOut).toBe(false);
  });

  test("detects timeout via .timedOut", () => {
    const result = runTestCommand(["sleep", "10"], 100);
    expect(result.timedOut).toBe(true);
  });

  test("timeout kills the command's child processes", () => {
    const marker = join(tmpdir(), `mutate4ts-child-${process.pid}.txt`);
    const result = runTestCommand(["sh", "-c", `sleep 30 & echo $! > ${marker}; wait`], 500);
    expect(result.timedOut).toBe(true);
    const pid = Number(readFileSync(marker, "utf8"));
    // SIGKILL is delivered asynchronously; poll briefly, then reap if it is still up.
    const died = waitUntilDead(pid, 250);
    if (isAlive(pid)) process.kill(pid, "SIGKILL");
    expect(died).toBe(true);
  });
});

function waitUntilDead(pid: number, budgetMs: number): boolean {
  const start = performance.now();
  while (performance.now() - start < budgetMs) {
    if (!isAlive(pid)) return true;
    Bun.sleepSync(10);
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
