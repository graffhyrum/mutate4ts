import { describe, expect, test } from "bun:test";
import { admitWorkers, MemoryGate, MemorySnapshot, readMemorySnapshot } from "./budget.ts";

function snapshot(availableKb: number, cpus = 8): MemorySnapshot {
  return new MemorySnapshot(availableKb, availableKb * 2, cpus);
}

describe("admitWorkers", () => {
  test("the cpu count bounds the pool", () => {
    expect(
      admitWorkers({ requested: 32, snapshot: snapshot(100_000_000, 4), perWorkerKb: 1024 }),
    ).toBe(4);
  });

  test("available memory bounds the pool after the reserve", () => {
    expect(
      admitWorkers({
        requested: 32,
        snapshot: snapshot(4 * 1024 * 1024, 32),
        perWorkerKb: 512 * 1024,
        reserveKb: 2 * 1024 * 1024,
      }),
    ).toBe(4);
  });

  test("one worker remains when memory is already below the reserve", () => {
    expect(
      admitWorkers({
        requested: 16,
        snapshot: snapshot(1024, 16),
        perWorkerKb: 256 * 1024,
        reserveKb: 2 * 1024 * 1024,
      }),
    ).toBe(1);
  });
});

describe("MemoryGate", () => {
  test("admit uses the measured footprint and the machine limit", async () => {
    const gate = new MemoryGate({ perWorkerKb: 1024 });
    expect(await gate.admit(3)).toBe(3);
  });

  test("a measured process raises the per-worker estimate", () => {
    const gate = new MemoryGate({ perWorkerKb: 1024 });
    gate.observe(4096);
    expect(gate.perWorkerKb()).toBe(5120);
  });

  test("smaller observations never lower the estimate", () => {
    const gate = new MemoryGate({ perWorkerKb: 8192 });
    gate.observe(1024);
    expect(gate.perWorkerKb()).toBe(8192);
  });

  test("acquire and release keep a slot budget", async () => {
    const gate = new MemoryGate({ perWorkerKb: 1024, reserveKb: 0 });
    await gate.acquire();
    await gate.acquire();
    gate.release();
    gate.release();
    await gate.acquire();
    gate.release();
  });

  test("acquire fails visibly when memory never frees up", async () => {
    const gate = new MemoryGate({
      perWorkerKb: 1024,
      reserveKb: Number.MAX_SAFE_INTEGER,
      maxWaitMs: 1,
    });
    await expect(gate.acquire()).rejects.toThrow("memory budget: no capacity");
    await expect(gate.acquire()).rejects.toThrow("memory budget: no capacity");
  });
});

describe("readMemorySnapshot", () => {
  test("reads real machine memory and cpu counts", async () => {
    const value = await readMemorySnapshot();
    expect(value.availableKb()).toBeGreaterThan(0);
    expect(value.totalKb()).toBeGreaterThanOrEqual(value.availableKb());
    expect(value.cpus()).toBeGreaterThan(0);
  });
});
