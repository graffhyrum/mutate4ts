import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boundedAvailableKb, cgroupAvailableKb } from "./cgroup.ts";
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

    gate.release();

    await Promise.resolve(expect(gate.acquire()).resolves.toBeUndefined());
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

  test("an injected cgroup limit clamps the reported memory", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mutate4ts-cgroup-clamp-"));
    const limit = join(dir, "limit");

    try {
      await Bun.write(limit, String(512 * 1024 * 1024));

      expect((await readMemorySnapshot([limit, "", "", ""])).availableKb()).toBe(512 * 1024);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("MemoryGate admission", () => {
  test("a low available-memory snapshot admits fewer workers", async () => {
    const gate = new MemoryGate({
      perWorkerKb: 256 * 1024,
      snapshot: async () => new MemorySnapshot(512 * 1024, 1024 * 1024, 32),
    });

    expect(await gate.admit(32)).toBe(1);
  });
});

describe("boundedAvailableKb", () => {
  test("no cgroup limit leaves the host value alone", () => {
    expect(boundedAvailableKb(4096, null)).toBe(4096);
  });

  test("a tighter cgroup limit wins", () => {
    expect(boundedAvailableKb(4096, 1024)).toBe(1024);
  });

  test("a looser cgroup limit cannot raise the host value", () => {
    expect(boundedAvailableKb(4096, 8192)).toBe(4096);
  });

  test("a full cgroup leaves nothing usable", () => {
    expect(boundedAvailableKb(4096, 0)).toBe(0);
  });
});

describe("cgroupAvailableKb", () => {
  test("reports a numeric limit or that none is visible", async () => {
    const value = await cgroupAvailableKb();

    expect(value === null || (Number.isFinite(value) && value >= 0)).toBe(true);
  });

  test("a v2 limit and current usage give the usable bytes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mutate4ts-cgroup-"));
    const limit = join(dir, "limit");
    const current = join(dir, "current");

    try {
      await Bun.write(limit, String(1024 * 1024 * 1024));

      await Bun.write(current, String(256 * 1024 * 1024));

      expect(await cgroupAvailableKb([limit, current, "", ""])).toBe(768 * 1024);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a v1 limit is used when no v2 limit exists", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mutate4ts-cgroup-"));
    const limit = join(dir, "v1limit");
    const used = join(dir, "v1used");

    try {
      await Bun.write(limit, String(512 * 1024 * 1024));

      await Bun.write(used, String(2 * 1024));

      expect(await cgroupAvailableKb(["", "", limit, used])).toBe(512 * 1024 - 2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an unbounded or absent cgroup reports no limit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mutate4ts-cgroup-"));
    const huge = join(dir, "huge");

    try {
      await Bun.write(huge, String(1e16));

      expect(await cgroupAvailableKb(["", "", "", ""])).toBeNull();

      expect(await cgroupAvailableKb(["", "", huge, ""])).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
