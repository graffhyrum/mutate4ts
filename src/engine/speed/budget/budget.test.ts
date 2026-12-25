import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boundedAvailableKb, cgroupAvailableKb, defaultCgroupPaths } from "./cgroup.ts";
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
    const current = join(dir, "current");

    try {
      await Bun.write(limit, String(512 * 1024 * 1024));

      await Bun.write(current, "0");

      expect(
        (
          await readMemorySnapshot([{ version: "v2", limit, current }], 2 * 1024 * 1024)
        ).availableKb(),
      ).toBe(512 * 1024);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a supplied host-memory value is used without a cgroup limit", async () => {
    expect((await readMemorySnapshot([], 0)).availableKb()).toBe(0);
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

      expect(await cgroupAvailableKb([{ version: "v2", limit, current }])).toBe(768 * 1024);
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

      expect(await cgroupAvailableKb([{ version: "v1", limit, current: used }])).toBe(
        512 * 1024 - 2,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the v1 unbounded sentinel is rejected only above its boundary", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mutate4ts-cgroup-v1-boundary-"));
    const limit = join(dir, "limit");
    const current = join(dir, "current");

    try {
      await Bun.write(limit, String(1e15));

      await Bun.write(current, "0");

      expect(await cgroupAvailableKb([{ version: "v1", limit, current }])).toBe(
        Math.floor(1e15 / 1024),
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("unknown cgroup usage does not assume the group is empty", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mutate4ts-cgroup-unknown-usage-"));
    const limit = join(dir, "limit");
    const missing = join(dir, "missing");

    try {
      await Bun.write(limit, String(1024 * 1024));

      expect(await cgroupAvailableKb([{ version: "v1", limit, current: missing }])).toBe(0);

      expect(await cgroupAvailableKb([{ version: "v2", limit, current: missing }])).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a numeric zero limit is not treated as absent", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mutate4ts-cgroup-zero-"));
    const limit = join(dir, "limit");
    const current = join(dir, "current");

    try {
      await Bun.write(limit, "0");

      await Bun.write(current, "0");

      expect(await cgroupAvailableKb([{ version: "v2", limit, current }])).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("empty, unreadable, and unbounded limits are not numeric zero", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mutate4ts-cgroup-empty-"));
    const empty = join(dir, "empty");
    const unbounded = join(dir, "unbounded");
    const missing = join(dir, "missing");

    try {
      await Bun.write(empty, "\n");

      await Bun.write(unbounded, "max");

      expect(await cgroupAvailableKb([{ version: "v2", limit: empty, current: "" }])).toBeNull();

      expect(
        await cgroupAvailableKb([{ version: "v2", limit: unbounded, current: "" }]),
      ).toBeNull();

      expect(await cgroupAvailableKb([{ version: "v2", limit: missing, current: "" }])).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("negative and infinite limits are not numeric limits", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mutate4ts-cgroup-invalid-number-"));
    const negative = join(dir, "negative");
    const infinite = join(dir, "infinite");
    const current = join(dir, "current");

    try {
      await Bun.write(negative, "-1");

      await Bun.write(infinite, "Infinity");

      await Bun.write(current, "0");

      expect(await cgroupAvailableKb([{ version: "v2", limit: negative, current }])).toBeNull();

      expect(await cgroupAvailableKb([{ version: "v2", limit: infinite, current }])).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("v2 membership resolves the mounted group and its tighter ancestor", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mutate4ts-cgroup-v2-mount-"));
    const mount = join(dir, "cgroup mount");
    const parent = join(mount, "run");
    const group = join(parent, "worker");
    const membership = join(dir, "membership");
    const mountInfo = join(dir, "mountinfo");
    const mib = 1024 * 1024;

    try {
      mkdirSync(group, { recursive: true });

      await Bun.write(membership, "0::/tenant/run/worker\n");

      await Bun.write(
        mountInfo,
        `36 25 0:32 /tenant ${mount.replaceAll(" ", "\\040")} rw - cgroup2 cgroup rw\n`,
      );

      await Bun.write(join(parent, "memory.max"), String(768 * mib));

      await Bun.write(join(parent, "memory.current"), String(700 * mib));

      await Bun.write(join(group, "memory.max"), String(1024 * mib));

      await Bun.write(join(group, "memory.current"), String(900 * mib));

      expect(
        await cgroupAvailableKb(
          await defaultCgroupPaths({ membershipPath: membership, mountInfoPath: mountInfo }),
        ),
      ).toBe(68 * 1024);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a namespace-ancestor mount uses its visible root limit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mutate4ts-cgroup-ancestor-mount-"));
    const mount = join(dir, "cgroup");
    const membership = join(dir, "membership");
    const mountInfo = join(dir, "mountinfo");
    const mib = 1024 * 1024;

    try {
      mkdirSync(mount, { recursive: true });

      await Bun.write(membership, "0::/tenant/run\n");

      await Bun.write(mountInfo, `36 25 0:32 /.. ${mount} rw - cgroup2 cgroup rw\n`);

      await Bun.write(join(mount, "memory.max"), String(1024 * mib));

      await Bun.write(join(mount, "memory.current"), String(768 * mib));

      expect(
        await cgroupAvailableKb(
          await defaultCgroupPaths({ membershipPath: membership, mountInfoPath: mountInfo }),
        ),
      ).toBe(256 * 1024);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a unified membership requires an empty controller field", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mutate4ts-cgroup-v2-membership-"));
    const mount = join(dir, "cgroup");

    try {
      expect(
        await pathsFor(dir, "0:memory:/tenant\n", `36 25 0:32 / ${mount} rw - cgroup2 cgroup rw\n`),
      ).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("v1 membership resolves the memory controller mount", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mutate4ts-cgroup-v1-mount-"));
    const mount = join(dir, "memory");
    const parent = join(mount, "run");
    const group = join(parent, "worker");
    const membership = join(dir, "membership");
    const mountInfo = join(dir, "mountinfo");
    const mib = 1024 * 1024;

    try {
      mkdirSync(group, { recursive: true });

      await Bun.write(membership, "7:cpu,memory:/tenant/run/worker\n");

      await Bun.write(mountInfo, `36 25 0:32 /tenant ${mount} rw - cgroup cgroup rw,cpu,memory\n`);

      await Bun.write(join(parent, "memory.limit_in_bytes"), String(512 * mib));

      await Bun.write(join(parent, "memory.usage_in_bytes"), String(400 * mib));

      await Bun.write(join(group, "memory.limit_in_bytes"), String(1024 * mib));

      await Bun.write(join(group, "memory.usage_in_bytes"), String(950 * mib));

      expect(
        await cgroupAvailableKb(
          await defaultCgroupPaths({ membershipPath: membership, mountInfoPath: mountInfo }),
        ),
      ).toBe(74 * 1024);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an unbounded or absent cgroup reports no limit", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mutate4ts-cgroup-"));
    const huge = join(dir, "huge");

    try {
      await Bun.write(huge, String(1e16));

      expect(await cgroupAvailableKb([])).toBeNull();

      expect(await cgroupAvailableKb([{ version: "v1", limit: huge, current: "" }])).toBeNull();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a v1 mount without the memory controller is ignored", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mutate4ts-cgroup-v1-controller-"));
    const mount = join(dir, "cpu");

    try {
      expect(
        await pathsFor(
          dir,
          "7:cpu,memory:/tenant\n",
          `36 25 0:32 /tenant ${mount} rw - cgroup cgroup rw,cpu\n`,
        ),
      ).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("invalid mount paths are ignored", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mutate4ts-cgroup-invalid-mount-"));
    const membership = join(dir, "membership");
    const mountInfo = join(dir, "mountinfo");

    try {
      await Bun.write(membership, "0::/tenant/run\n");

      await Bun.write(mountInfo, "36 25 0:32 /tenant relative rw - cgroup2 cgroup rw\n");

      expect(
        await defaultCgroupPaths({ membershipPath: membership, mountInfoPath: mountInfo }),
      ).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("memberships outside the mount root are ignored", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mutate4ts-cgroup-outside-mount-"));
    const mount = join(dir, "cgroup");

    try {
      expect(
        await pathsFor(
          dir,
          "0::/outside/run\n",
          `36 25 0:32 /tenant ${mount} rw - cgroup2 cgroup rw\n`,
        ),
      ).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("mount-root and exact-root memberships include root limits", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mutate4ts-cgroup-root-"));
    const mount = join(dir, "cgroup");

    try {
      const rootPaths = await pathsFor(
        dir,
        "0::/tenant/run\n",
        `36 25 0:32 / ${mount} rw - cgroup2 cgroup rw\n`,
      );

      expect(rootPaths.map((path) => path.limit)).toEqual([
        join(mount, "tenant", "run", "memory.max"),
        join(mount, "tenant", "memory.max"),
        join(mount, "memory.max"),
      ]);

      const exactPaths = await pathsFor(
        dir,
        "0::/tenant\n",
        `36 25 0:32 /tenant ${mount} rw - cgroup2 cgroup rw\n`,
      );

      expect(exactPaths.map((path) => path.limit)).toEqual([join(mount, "memory.max")]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("membership paths with dot segments are ignored", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mutate4ts-cgroup-dot-path-"));
    const mount = join(dir, "cgroup");

    try {
      expect(
        await pathsFor(dir, "0::/tenant/./run\n", `36 25 0:32 / ${mount} rw - cgroup2 cgroup rw\n`),
      ).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

async function pathsFor(dir: string, membershipText: string, mountInfoText: string) {
  const membershipPath = join(dir, "membership");
  const mountInfoPath = join(dir, "mountinfo");

  await Bun.write(membershipPath, membershipText);

  await Bun.write(mountInfoPath, mountInfoText);

  return defaultCgroupPaths({ membershipPath, mountInfoPath });
}
