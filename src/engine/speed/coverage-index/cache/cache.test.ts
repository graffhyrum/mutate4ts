import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cacheDirectory } from "../../cache/cache.ts";
import { coverageKey, loadCoverageCache, saveCoverageCache } from "./cache.ts";
import { CoverageIndex } from "../index/index.ts";

const command = ["bun", "test"] as const;
let root: string;
let cacheHome: string;
let priorCacheHome: string | undefined;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "mutate4ts-cov-cache-"));

  cacheHome = mkdtempSync(join(tmpdir(), "mutate4ts-cache-home-"));

  priorCacheHome = process.env.XDG_CACHE_HOME;

  process.env.XDG_CACHE_HOME = cacheHome;

  mkdirSync(join(root, "src"), { recursive: true });

  await Bun.write(join(root, "src", "a.ts"), "export const a = 1;\n");

  await Bun.write(join(root, "a.test.ts"), "test('a', () => {});\n");
});

afterEach(() => {
  if (priorCacheHome === undefined) delete process.env.XDG_CACHE_HOME;
  else process.env.XDG_CACHE_HOME = priorCacheHome;

  rmSync(root, { recursive: true, force: true });

  rmSync(cacheHome, { recursive: true, force: true });
});

function index() {
  return new CoverageIndex(
    root,
    new Map([["src/a.ts", new Map([[2, ["a.test.ts"]]])]]),
    new Map([["a.test.ts", 120]]),
  );
}

describe("coverageKey", () => {
  test("a source edit changes the key", async () => {
    const before = await coverageKey(root, command);

    await Bun.write(join(root, "src", "a.ts"), "export const a = 2;\n");

    expect(await coverageKey(root, command)).not.toBe(before);
  });

  test("a different command changes the key", async () => {
    expect(await coverageKey(root, ["bun", "test", "--bail=1"])).not.toBe(
      await coverageKey(root, command),
    );
  });

  test("an unchanged tree keeps the key", async () => {
    expect(await coverageKey(root, command)).toBe(await coverageKey(root, command));
  });

  test("data fixtures with any extension invalidate the key", async () => {
    const before = await coverageKey(root, command);

    mkdirSync(join(root, "fixtures"), { recursive: true });

    await Bun.write(join(root, "fixtures", "mode.dat"), "on");

    expect(await coverageKey(root, command)).not.toBe(before);
  });

  test("hidden fixture files invalidate the key", async () => {
    const before = await coverageKey(root, command);

    mkdirSync(join(root, ".fixtures"), { recursive: true });

    await Bun.write(join(root, ".fixtures", ".mode.txt"), "on");

    expect(await coverageKey(root, command)).not.toBe(before);
  });

  test("hidden tabular fixtures invalidate the key", async () => {
    const before = await coverageKey(root, command);

    mkdirSync(join(root, ".fixtures"), { recursive: true });

    await Bun.write(join(root, ".fixtures", "data.tsv"), "a\tb\n");

    expect(await coverageKey(root, command)).not.toBe(before);
  });

  test("readable audit inputs invalidate the key but docs do not", async () => {
    const before = await coverageKey(root, command);

    mkdirSync(join(root, ".audit"), { recursive: true });

    await Bun.write(join(root, ".audit", "trail.tsv"), "row\n");

    const withAuditInput = await coverageKey(root, command);

    expect(withAuditInput).not.toBe(before);

    await Bun.write(join(root, "README.md"), "changed\n");

    expect(await coverageKey(root, command)).toBe(withAuditInput);
  });

  test("data fixtures and env files invalidate the key", async () => {
    const before = await coverageKey(root, command);

    await Bun.write(join(root, "mode.yaml"), "mode: on\n");

    const withFixture = await coverageKey(root, command);

    expect(withFixture).not.toBe(before);

    await Bun.write(join(root, ".env"), "FEATURE=on\n");

    const withEnv = await coverageKey(root, command);

    expect(withEnv).not.toBe(withFixture);

    await Bun.write(join(root, ".env.md"), "FEATURE=off\n");

    const withExtendedEnv = await coverageKey(root, command);

    expect(withExtendedEnv).not.toBe(withEnv);

    mkdirSync(join(root, ".fixtures"), { recursive: true });

    await Bun.write(join(root, ".fixtures", "mode.txt"), "on\n");

    expect(await coverageKey(root, command)).not.toBe(withExtendedEnv);
  });

  test("a nested coverage output is ignored but regular info fixtures are included", async () => {
    await Bun.write(
      join(root, "bunfig.toml"),
      ["[test]", "coverage = true", 'coverageDir = "artifacts/cov"', ""].join("\n"),
    );

    const before = await coverageKey(root, command);

    mkdirSync(join(root, "artifacts", "cov"), { recursive: true });

    await Bun.write(join(root, "artifacts", "cov", "lcov.info"), "generated\n");

    expect(await coverageKey(root, command)).toBe(before);

    mkdirSync(join(root, "fixtures"), { recursive: true });

    await Bun.write(join(root, "fixtures", "baseline.info"), "fixture\n");

    expect(await coverageKey(root, command)).not.toBe(before);
  });

  test("a root coverage report does not invalidate the key", async () => {
    await Bun.write(join(root, "bunfig.toml"), ["[test]", 'coverageDir = "."', ""].join("\n"));

    const before = await coverageKey(root, command);

    await Bun.write(join(root, "lcov.info"), "generated\n");

    expect(await coverageKey(root, command)).toBe(before);
  });

  test("a source file beside coverage output still invalidates the key", async () => {
    await Bun.write(join(root, "bunfig.toml"), ["[test]", 'coverageDir = "src"', ""].join("\n"));

    const before = await coverageKey(root, command);

    await Bun.write(join(root, "src", "lcov.info"), "generated\n");

    expect(await coverageKey(root, command)).toBe(before);

    await Bun.write(join(root, "src", "a.ts"), "export const a = 2;\n");

    expect(await coverageKey(root, command)).not.toBe(before);
  });
});

describe("coverage cache", () => {
  test("a missing cache loads as null", async () => {
    expect(await loadCoverageCache(root, command)).toBeNull();
  });

  test("a saved index loads with the same covering tests and durations", async () => {
    await saveCoverageCache(root, command, index());

    const loaded = await loadCoverageCache(root, command);

    expect(loaded?.coveringTests("src/a.ts", [2])).toEqual(["a.test.ts"]);
    expect(loaded?.durationMs(["a.test.ts"])).toBe(120);
    expect(loaded?.coveringTests("src/a.ts", [99])).toEqual([]);
  });

  test("an edited tree does not reuse the old index", async () => {
    await saveCoverageCache(root, command, index());

    await Bun.write(join(root, "src", "a.ts"), "export const a = 2;\n");

    expect(await loadCoverageCache(root, command)).toBeNull();
  });

  test("an explicit key survives later edits to the tree", async () => {
    const key = await coverageKey(root, command);

    await saveCoverageCache(root, command, index(), key);

    await Bun.write(join(root, "src", "a.ts"), "export const a = 2;\n");

    const path = join(cacheDirectory(root), "coverage", `${process.pid}.json`);

    expect(JSON.parse(await Bun.file(path).text()).key).toBe(key);

    expect(await loadCoverageCache(root, command, key)).not.toBeNull();
  });

  test("a shard from another writer is readable", async () => {
    const dir = join(cacheDirectory(root), "coverage");

    mkdirSync(dir, { recursive: true });

    const key = await coverageKey(root, command);

    await Bun.write(
      join(dir, "other.json"),
      JSON.stringify({
        version: 2,
        key,
        lines: { "src/a.ts": { "3": ["a.test.ts"] } },
        durations: { "a.test.ts": 77 },
      }),
    );

    const loaded = await loadCoverageCache(root, command);

    expect(loaded?.coveringTests("src/a.ts", [3])).toEqual(["a.test.ts"]);
    expect(loaded?.durationMs(["a.test.ts"])).toBe(77);
  });

  test("a corrupt document loads as null", async () => {
    const dir = join(cacheDirectory(root), "coverage");

    mkdirSync(dir, { recursive: true });

    await Bun.write(join(dir, `${process.pid}.json`), "{not json");

    expect(await loadCoverageCache(root, command)).toBeNull();
  });

  test("a cache from the previous key rules loads as null", async () => {
    const dir = join(cacheDirectory(root), "coverage");

    const key = await coverageKey(root, command);

    mkdirSync(dir, { recursive: true });

    await Bun.write(
      join(dir, `${process.pid}.json`),
      JSON.stringify({
        version: 1,
        key,
        lines: { "src/a.ts": { "2": ["a.test.ts"] } },
        durations: { "a.test.ts": 120 },
      }),
    );

    expect(await loadCoverageCache(root, command)).toBeNull();
  });

  test("a cache home inside the project cannot invalidate its own key", async () => {
    process.env.XDG_CACHE_HOME = join(root, "cache-home");

    const outside = cacheDirectory(root);

    expect(outside.startsWith(root)).toBe(false);

    await saveCoverageCache(root, command, index());

    expect(await loadCoverageCache(root, command)).not.toBeNull();
  });
});
