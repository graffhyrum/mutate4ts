import { describe, expect, test } from "bun:test";
import { admitWorkers, MemorySnapshot, readMemorySnapshot } from "./memory.ts";
import { MemoryGate, splitWorkers } from "./budget.ts";

function snapshot(availableKb: number, cpus = 8) {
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

  test("a larger measured footprint lowers the admitted worker count", () => {
    const input = {
      requested: 32,
      snapshot: new MemorySnapshot(4 * 1024 * 1024, 8 * 1024 * 1024, 32),
      reserveKb: 2 * 1024 * 1024,
    };

    expect(admitWorkers({ ...input, perWorkerKb: 64 * 1024 })).toBe(32);
    expect(admitWorkers({ ...input, perWorkerKb: 1024 * 1024 })).toBe(2);
  });
});

describe("splitWorkers", () => {
  test("files are spread when there are more of them than workers", () => {
    expect(splitWorkers(8, 6)).toEqual([6, 1]);
  });

  test("workers are shared across files when there are few files", () => {
    expect(splitWorkers(8, 2)).toEqual([2, 4]);
  });

  test("a low budget still admits one file and one worker", () => {
    expect(splitWorkers(2, 6)).toEqual([2, 1]);
    expect(splitWorkers(0, 3)).toEqual([1, 1]);
  });
});

describe("MemoryGate", () => {
  test("admit uses an injected snapshot instead of the host", async () => {
    const gate = new MemoryGate({
      perWorkerKb: 1024,
      snapshot: async () => new MemorySnapshot(100_000_000, 200_000_000, 8),
    });

    expect(await gate.admit(3)).toBe(3);
  });

  test("a machine below the reserve still admits one worker", async () => {
    const gate = new MemoryGate({
      perWorkerKb: 1024,
      reserveKb: 2 * 1024 * 1024,
      maxWaitMs: 1,
      snapshot: async () => new MemorySnapshot(1024, 2 * 1024 * 1024, 8),
    });

    expect(await gate.admit(3)).toBe(1);

    await Promise.resolve(expect(gate.acquire()).resolves.toBeUndefined());

    await Promise.resolve(expect(gate.acquire()).rejects.toThrow("memory budget: no capacity"));
  });

  test("a pending admission is counted before its RSS is visible", async () => {
    const gate = new MemoryGate({
      perWorkerKb: 1024,
      reserveKb: 0,
      maxWaitMs: 1,
      snapshot: async () => new MemorySnapshot(1024, 2048, 8),
    });

    await Promise.resolve(expect(gate.acquire()).resolves.toBeUndefined());

    await Promise.resolve(expect(gate.acquire()).rejects.toThrow("memory budget: no capacity"));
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

    expect(await gate.admit(1)).toBe(1);

    await gate.acquire();

    gate.release();
  });

  test("an abort signal releases a worker waiting for a slot", async () => {
    const gate = new MemoryGate({
      perWorkerKb: 1024,
      reserveKb: Number.MAX_SAFE_INTEGER,
      maxWaitMs: 1000,
      snapshot: async () => new MemorySnapshot(1024, 2048, 8),
    });

    await gate.acquire();

    const controller = new AbortController();
    const waiting = gate.acquire(controller.signal);

    controller.abort();

    await Promise.resolve(expect(waiting).rejects.toThrow("memory budget: cancelled"));
  });

  test("acquire fails visibly when memory never frees up", async () => {
    const gate = new MemoryGate({
      perWorkerKb: 1024,
      reserveKb: Number.MAX_SAFE_INTEGER,
      maxWaitMs: 1,
    });

    await Promise.resolve(expect(gate.acquire()).resolves.toBeUndefined());

    await Promise.resolve(expect(gate.acquire()).rejects.toThrow("memory budget: no capacity"));

    await Promise.resolve(expect(gate.acquire()).rejects.toThrow("memory budget: no capacity"));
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
