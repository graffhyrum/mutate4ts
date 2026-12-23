import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { utimes } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { cacheDirectory, loadResultCache, ResultCache } from "./cache.ts";

describe("loadResultCache", () => {
  test("a corrupt cache loads as empty and can be rewritten", async () => {
    const root = tempProject();

    try {
      const dir = cacheDirectory(root);

      mkdirSync(join(dir, "results"), { recursive: true });

      await Bun.write(join(dir, "results", "corrupt.json"), "{not json");

      const cache = await loadResultCache(root, "use");

      expect(cache.lookup("anything")).toBeNull();

      cache.remember("k", { status: "survived" });

      await cache.flush();

      const reloaded = await loadResultCache(root, "use");

      expect(reloaded.lookup("k")).toEqual({ status: "survived" });
    } finally {
      rmSync(cacheDirectory(root), { recursive: true, force: true });

      rmSync(root, { recursive: true, force: true });
    }
  });

  test("the newest shard wins when two shards disagree", async () => {
    const root = tempProject();

    try {
      const dir = join(cacheDirectory(root), "results");

      mkdirSync(dir, { recursive: true });

      const oldPath = join(dir, "old.json");
      const newPath = join(dir, "new.json");

      await Bun.write(
        oldPath,
        JSON.stringify({ version: 1, entries: { k: { status: "survived" } } }),
      );

      await Bun.write(
        newPath,
        JSON.stringify({ version: 1, entries: { k: { status: "killed", exitCode: 1 } } }),
      );

      const now = Date.now();

      await utimes(oldPath, new Date(now - 10000), new Date(now - 10000));

      await utimes(newPath, new Date(now), new Date(now));

      const cache = await loadResultCache(root, "use");

      expect(cache.lookup("k")).toEqual({ status: "killed", exitCode: 1 });
    } finally {
      rmSync(cacheDirectory(root), { recursive: true, force: true });

      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a shard that vanished before it was read is ignored", async () => {
    const root = tempProject();

    try {
      const dir = join(cacheDirectory(root), "results");

      mkdirSync(dir, { recursive: true });

      symlinkSync(join(dir, "missing-target"), join(dir, "gone.json"));

      const cache = await loadResultCache(root, "use");

      expect(cache.lookup("anything")).toBeNull();
    } finally {
      rmSync(cacheDirectory(root), { recursive: true, force: true });

      rmSync(root, { recursive: true, force: true });
    }
  });

  test("shards from different writers are merged on read", async () => {
    const root = tempProject();

    try {
      const dir = join(cacheDirectory(root), "results");

      mkdirSync(dir, { recursive: true });

      await Bun.write(
        join(dir, "111.json"),
        JSON.stringify({ version: 1, entries: { a: { status: "survived" } } }),
      );

      await Bun.write(
        join(dir, "222.json"),
        JSON.stringify({ version: 1, entries: { b: { status: "killed", exitCode: 1 } } }),
      );

      const cache = await loadResultCache(root, "use");

      expect(cache.lookup("a")).toEqual({ status: "survived" });
      expect(cache.lookup("b")).toEqual({ status: "killed", exitCode: 1 });
    } finally {
      rmSync(cacheDirectory(root), { recursive: true, force: true });

      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("ResultCache", () => {
  test("timeouts and errors are never remembered", () => {
    const cache = new ResultCache(null, new Map());

    cache.remember("t", { status: "timeout", timeoutMs: 100 });

    cache.remember("e", { status: "error", message: "boom" });

    expect([cache.lookup("t"), cache.lookup("e")]).toEqual([null, null]);
  });

  test("a failed flush does not poison later flushes", async () => {
    const root = tempProject();

    try {
      await Bun.write(join(root, "blocker"), "not a directory");

      const blocked = join(root, "blocker", "results.json");
      const bad = new ResultCache(blocked, new Map());

      bad.remember("k", { status: "survived" });

      await Promise.resolve(expect(bad.flush()).rejects.toBeDefined());

      const path = join(cacheDirectory(root), "results", "other-writer.json");
      const good = new ResultCache(path, new Map());

      good.remember("k", { status: "survived" });

      await good.flush();

      const loaded = await loadResultCache(root, "use");

      expect(loaded.lookup("k")).toEqual({ status: "survived" });
    } finally {
      rmSync(cacheDirectory(root), { recursive: true, force: true });

      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a remember during an in-flight flush is still persisted", async () => {
    const root = tempProject();

    try {
      const path = join(cacheDirectory(root), "results", `${process.pid}.json`);
      const cache = new ResultCache(path, new Map());

      cache.remember("a", { status: "survived" });

      const flushing = cache.flush();

      cache.remember("b", { status: "killed", exitCode: 1 });

      await flushing;

      await cache.flush();

      const loaded = await loadResultCache(root, "use");

      expect(loaded.lookup("a")).toEqual({ status: "survived" });
      expect(loaded.lookup("b")).toEqual({ status: "killed", exitCode: 1 });
    } finally {
      rmSync(cacheDirectory(root), { recursive: true, force: true });

      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("cacheDirectory", () => {
  test("the fallback stays outside the project root", () => {
    const home = homedir();
    const path = cacheDirectory(home);

    expect(path === home || path.startsWith(`${home}/`)).toBe(false);
  });
});

function tempProject() {
  return mkdtempSync(join(tmpdir(), "mutate4ts-result-cache-"));
}
