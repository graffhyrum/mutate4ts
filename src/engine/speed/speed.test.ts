import { test, expect, describe } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { utimes } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Exit } from "effect";
import { parsedCli } from "../../cli/options/options.ts";
import { prepareMutationRun } from "../../cli/run/prepare.ts";
import { mutationSite } from "../../mutations/types.ts";
import { mutationSpan } from "../ast/span.ts";
import { executeMutations } from "../run/execute.ts";
import { computeTimeoutMs } from "../run/timeout.ts";
import { fromStored } from "../score/result.ts";
import { bailCommand, coverageArgv, selectedTestCommand, testPositionals } from "./bun-args.ts";
import { MemoryGate } from "./budget/budget.ts";
import { cacheDirectory, loadResultCache, ResultCache } from "./cache/cache.ts";
import { collectCoverage, isBunTestCommand } from "./coverage-index/collect.ts";
import { CoverageIndex } from "./coverage-index/index.ts";
import { parseLcov } from "./coverage-index/lcov.ts";
import { createSandbox } from "./sandbox.ts";
import { buildPlan, hashTests, linesTouched, restoreFile, writeMutant } from "./work.ts";

async function tinyTestProject() {
  const root = tempProject();

  mkdirSync(join(root, "src"), { recursive: true });

  await Bun.write(
    join(root, "bunfig.toml"),
    ["[test]", "coverage = true", "coverageThreshold = 0.95", 'coverageDir = "cov"', ""].join("\n"),
  );

  await Bun.write(
    join(root, "src", "target.ts"),
    [
      "export function pick(flag: boolean): number {",
      "  if (flag) return 1;",
      "  return 0;",
      "}",
      "",
    ].join("\n"),
  );

  for (const [name, call] of [
    ["a.test.ts", "pick(true)).toBe(1"],
    ["b.test.ts", "pick(false)).toBe(0"],
  ] as const) {
    await Bun.write(
      join(root, name),
      [
        'import { test, expect } from "bun:test";',
        'import { pick } from "./src/target";',
        `test("branch", () => { expect(${call}); });`,
        "",
      ].join("\n"),
    );
  }

  return root;
}

function tempProject() {
  return mkdtempSync(join(tmpdir(), "mutate4ts-speed-"));
}

function site(filePath: string, start: number, end: number) {
  return mutationSite({
    filePath,
    span: mutationSpan(start, end),
    originalText: "true",
    mutatedText: "false",
    category: { kind: "null-return" },
    description: "d",
    line: 1,
    column: 1,
  });
}

describe("selectedTestCommand", () => {
  test("a bail flag and caller paths are replaced by --bail=1 and the selected file", () => {
    const command = ["bun", "test", "--timeout", "5000", "--bail=4", "src/a.ts", "src/b.ts"];

    expect(selectedTestCommand(command, ["src/a.test.ts"])).toEqual([
      "bun",
      "test",
      "--bail=1",
      "--timeout",
      "5000",
      "src/a.test.ts",
    ]);
  });

  test("a paired bail flag is dropped", () => {
    expect(
      selectedTestCommand(["bun", "test", "--bail", "3", "src/a.ts"], ["src/a.test.ts"]),
    ).toEqual(["bun", "test", "--bail=1", "src/a.test.ts"]);
  });
});

describe("coverageArgv", () => {
  test("a value flag is kept and the coverage reporter is replaced", () => {
    const command = ["bun", "test", "--timeout", "5000", "--coverage-reporter=text", "--bail=2"];

    expect(coverageArgv(command, "src/a.test.ts")).toEqual([
      "bun",
      "test",
      "--coverage",
      "--coverage-reporter=lcov",
      "--timeout",
      "5000",
      "src/a.test.ts",
    ]);
  });

  test("coverage flags and caller positionals are dropped", () => {
    expect(
      coverageArgv(
        ["bun", "test", "--coverage-dir", "old", "--coverage-reporter=text", "--", "src/a.ts"],
        "src/a.test.ts",
      ),
    ).toEqual(["bun", "test", "--coverage", "--coverage-reporter=lcov", "src/a.test.ts"]);
  });
});

describe("testPositionals", () => {
  test("value flags are skipped", () => {
    expect(testPositionals(["src/a.test.ts", "--timeout", "5000", "src/b.test.ts"])).toEqual([
      "src/a.test.ts",
      "src/b.test.ts",
    ]);
  });

  test("the -- separator keeps later tokens as paths", () => {
    expect(testPositionals(["--", "src/a.test.ts", "--timeout"])).toEqual([
      "src/a.test.ts",
      "--timeout",
    ]);
  });
});

describe("CoverageIndex", () => {
  const index = new CoverageIndex(
    "/project",
    new Map([["src/t.ts", new Map([[2, ["src/a.test.ts"]]])]]),
    new Map([["src/a.test.ts", 120]]),
  );

  describe("coveringTests", () => {
    test("covered lines select their test files", () => {
      expect(index.coveringTests("src/t.ts", [2])).toEqual(["src/a.test.ts"]);
    });

    test("uncovered lines select no test files", () => {
      expect(index.coveringTests("src/t.ts", [3])).toEqual([]);
    });
  });

  test("totalDurationMs sums all selected test durations", () => {
    const index = new CoverageIndex(
      "/project",
      new Map(),
      new Map([
        ["src/a.test.ts", 120],
        ["src/b.test.ts", 80],
      ]),
    );

    expect(index.totalDurationMs()).toBe(200);
  });

  describe("durationMs", () => {
    test("the budget sums the selected test durations", () => {
      expect(index.durationMs(["src/a.test.ts"])).toBe(120);
    });
  });
});

describe("linesTouched", () => {
  test("a multiline mutation touches every line it spans", () => {
    expect(linesTouched("a\nb\nc", 0, 3)).toEqual([1, 2]);
  });
});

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

      const saved = await Bun.file(join(dir, "results", `${process.pid}.json`)).text();

      expect(JSON.parse(saved).entries.k).toEqual({ status: "survived" });
    } finally {
      rmSync(cacheDirectory(root), { recursive: true, force: true });

      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("loadResultCache", () => {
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

      expect(await Bun.file(path).exists()).toBe(true);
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

      const entries = JSON.parse(await Bun.file(path).text()).entries;

      expect(entries.a).toEqual({ status: "survived" });
      expect(entries.b).toEqual({ status: "killed", exitCode: 1 });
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

describe("createSandbox", () => {
  test("nested source coverage is kept but root coverage output is dropped", async () => {
    const root = tempProject();

    try {
      mkdirSync(join(root, "src", "coverage"), { recursive: true });

      mkdirSync(join(root, "coverage"), { recursive: true });

      mkdirSync(join(root, ".git"), { recursive: true });

      await Bun.write(join(root, "src", "coverage", "resolve.ts"), "export const ok = 1;\n");

      await Bun.write(join(root, "coverage", "lcov.info"), "stale report");

      await Bun.write(join(root, ".git", "HEAD"), "ref: refs/heads/main\n");

      const box = await createSandbox(root);

      try {
        expect(await Bun.file(join(box.root, "src", "coverage", "resolve.ts")).exists()).toBe(true);

        expect(await Bun.file(join(box.root, "coverage", "lcov.info")).exists()).toBe(false);

        expect(await Bun.file(join(box.root, ".git", "HEAD")).exists()).toBe(false);
      } finally {
        await box.remove();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("writeMutant and restoreFile", () => {
  test("a worker copy leaves the original bytes unchanged", async () => {
    const root = tempProject();

    try {
      const original = "export const flag = true;\n";

      mkdirSync(join(root, "src"), { recursive: true });

      await Bun.write(join(root, "src", "target.ts"), original);

      const box = await createSandbox(root);

      try {
        const dest = box.mappedPath("src/target.ts");

        await writeMutant(join(root, "src/target.ts"), dest, "export const flag = false;\n");

        expect(await Bun.file(join(root, "src/target.ts")).text()).toBe(original);

        expect(await Bun.file(dest).text()).toContain("false");

        await restoreFile(dest, original, "src/target.ts");

        expect(await Bun.file(dest).text()).toBe(original);
      } finally {
        await box.remove();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("collectCoverage", () => {
  test("nested source coverage is kept and root coverage output is skipped", async () => {
    const root = tempProject();

    try {
      const original = "export const value = 1;\n";

      mkdirSync(join(root, "src", "coverage"), { recursive: true });

      mkdirSync(join(root, "coverage"), { recursive: true });

      await Bun.write(join(root, "src", "target.ts"), original);

      await Bun.write(
        join(root, "src", "coverage", "nested.test.ts"),
        [
          'import { test, expect } from "bun:test";',
          'import { value } from "../target";',
          'test("value", () => { expect(value).toBe(1); });',
          "",
        ].join("\n"),
      );

      await Bun.write(
        join(root, "coverage", "ignored.test.ts"),
        "throw new Error('not a test');\n",
      );

      const index = await collectCoverage({
        projectRoot: root,
        command: ["bun", "test"],
        concurrency: 1,
      });

      expect(index.coveringTests("src/target.ts", [1])).toContain("src/coverage/nested.test.ts");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("per-file hits select covering tests for each line", async () => {
    const root = await tinyTestProject();

    try {
      const index = await collectCoverage({
        projectRoot: root,
        command: ["bun", "test", "a.test.ts", "b.test.ts", "src", "missing.test.ts"],
        concurrency: 2,
      });

      expect(index.coveringTests("src/target.ts", [3])).toEqual(["b.test.ts"]);
      expect(index.coveringTests("src/target.ts", [2])).toEqual(["a.test.ts", "b.test.ts"]);
      expect(index.coveringTests("src/target.ts", [2, 3])).toEqual(["a.test.ts", "b.test.ts"]);
      expect(index.coveringTests("src/target.ts", [99])).toEqual([]);
      expect(index.durationMs(["a.test.ts"])).toBeGreaterThan(0);
      expect(index.durationMs(["missing.test.ts"])).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("more worker copies do not change the measured index", async () => {
    const root = await tinyTestProject();

    try {
      const input = {
        projectRoot: root,
        command: ["bun", "test"],
        noCache: true,
      };

      const single = await collectCoverage({ ...input, concurrency: 1 });

      const parallel = await collectCoverage({ ...input, concurrency: 3 });

      expect(parallel.coveringTests("src/target.ts", [2, 3])).toEqual(
        single.coveringTests("src/target.ts", [2, 3]),
      );

      expect(parallel.durationMs(["a.test.ts", "b.test.ts"])).toBeGreaterThan(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a missing test executable is reported as a spawn error", async () => {
    const root = await tinyTestProject();

    try {
      await Promise.resolve(
        expect(
          collectCoverage({
            projectRoot: root,
            command: ["mutate4ts-missing-test-executable"],
            concurrency: 1,
          }),
        ).rejects.toThrow("could not run mutate4ts-missing-test-executable"),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("no positionals discover every test file", async () => {
    const root = await tinyTestProject();

    try {
      const index = await collectCoverage({
        projectRoot: root,
        command: ["bun", "test"],
        concurrency: 1,
      });

      const covering = index.coveringTests("src/target.ts", [2]);

      expect(covering).toContain("a.test.ts");
      expect(covering).toContain("b.test.ts");
      expect(index.durationMs(["a.test.ts", "b.test.ts"])).toBeGreaterThan(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a failing test file fails the coverage pass", async () => {
    const root = await tinyTestProject();

    try {
      await Bun.write(
        join(root, "bad.test.ts"),
        [
          'import { test, expect } from "bun:test";',
          'test("fails", () => { expect(1).toBe(2); });',
          "",
        ].join("\n"),
      );

      await Promise.resolve(
        expect(
          collectCoverage({
            projectRoot: root,
            command: ["bun", "test", "bad.test.ts"],
            concurrency: 1,
          }),
        ).rejects.toMatchObject({ _tag: "BaselineFailedError" }),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("executeMutations", () => {
  test("uncovered mutants survive without running tests", async () => {
    const root = tempProject();

    try {
      const original = "export const flag = true;\n";
      const filePath = join(root, "target.ts");

      await Bun.write(filePath, original);

      const start = original.indexOf("true");
      const target = site(filePath, start, start + 4);

      const results = await Effect.runPromise(
        executeMutations({
          sites: [target],
          filePath,
          originalSource: original,
          testCommand: ["bun", "test", "missing.test.ts"],
          timeoutMs: 5000,
          onProgress: () => undefined,
          projectRoot: root,
          coverage: new CoverageIndex(root, new Map(), new Map()),
        }),
      );

      expect(results[0]?.outcome.status).toBe("survived");
      expect(results[0]?.noCoverage).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a directory source path is reported as an error", async () => {
    const root = tempProject();

    try {
      const dir = join(root, "target.ts");

      mkdirSync(dir);

      const results = await Effect.runPromise(
        executeMutations({
          sites: [site(dir, 0, 4)],
          filePath: dir,
          originalSource: "true",
          testCommand: ["bun", "test"],
          timeoutMs: 5000,
          onProgress: () => undefined,
          projectRoot: root,
        }),
      );

      expect(results[0]?.outcome.status).toBe("error");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a failing test command is reported as killed", async () => {
    const root = tempProject();

    try {
      const filePath = join(root, "target.ts");

      await Bun.write(filePath, "a\nb\n");

      const results = await Effect.runPromise(
        executeMutations({
          sites: [site(filePath, 0, 1)],
          filePath,
          originalSource: "a\nb\n",
          testCommand: ["false"],
          timeoutMs: 5000,
          onProgress: () => undefined,
          projectRoot: root,
        }),
      );

      expect(results[0]?.outcome.status).toBe("killed");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a worker with no memory capacity fails the run", async () => {
    const root = tempProject();

    try {
      const filePath = join(root, "target.ts");

      await Bun.write(filePath, "a\nb\n");

      const gate = new MemoryGate({
        perWorkerKb: 1024,
        reserveKb: Number.MAX_SAFE_INTEGER,
        maxWaitMs: 1,
      });

      await gate.acquire();

      const exit = await Effect.runPromiseExit(
        executeMutations({
          sites: [site(filePath, 0, 1)],
          filePath,
          originalSource: "a\nb\n",
          testCommand: ["true"],
          timeoutMs: 5000,
          onProgress: () => undefined,
          projectRoot: root,
          gate,
        }),
      );

      expect(Exit.isFailure(exit)).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("bailCommand", () => {
  test("a separator keeps later tokens as arguments", () => {
    expect(bailCommand(["bun", "test", "--", "a.test.ts"])).toEqual([
      "bun",
      "test",
      "--bail=1",
      "--",
      "a.test.ts",
    ]);
  });
});

describe("parseLcov", () => {
  const roots = ["/project", "/real/project"];

  test("source paths under a root keep only executed lines", () => {
    const text = [
      "SF:/project/src/t.ts",
      "DA:2,1",
      "DA:3,0",
      "DA:4,3",
      "end_of_record",
      "SF:/real/project/src/u.ts",
      "DA:5,2",
      "end_of_record",
      "",
    ].join("\n");

    const hits = parseLcov(text, roots);

    expect([...hits.keys()].sort()).toEqual(["src/t.ts", "src/u.ts"]);
    expect([...(hits.get("src/t.ts") ?? [])].sort((a, b) => a - b)).toEqual([2, 4]);
    expect([...(hits.get("src/u.ts") ?? [])]).toEqual([5]);
  });

  test("out-of-root records, path escapes and malformed entries are ignored", () => {
    const text = [
      "SF:/elsewhere/secret.ts",
      "DA:1,1",
      "end_of_record",
      "SF:src/../escape.ts",
      "DA:1,1",
      "end_of_record",
      "SF:src\\win.ts",
      "DA:7,1",
      "DA:not-a-line,1",
      "DA:8",
      "end_of_record",
      "DA:9,1",
      "",
    ].join("\n");

    const hits = parseLcov(text, roots);

    expect([...hits.keys()]).toEqual(["src/win.ts"]);
    expect([...(hits.get("src/win.ts") ?? [])]).toEqual([7]);
  });

  test("dot-prefixed relative paths are normalized", () => {
    const hits = parseLcov(
      ["SF:./src/a.ts", "DA:1,1", "end_of_record", "SF:src/b.ts", "DA:2,1", ""].join("\n"),
      roots,
    );

    expect([...hits.keys()].sort()).toEqual(["src/a.ts", "src/b.ts"]);
  });
});

describe("isBunTestCommand", () => {
  test("a bare bun test command is detected", () => {
    expect(isBunTestCommand(["bun", "test", "a.test.ts"])).toBe(true);
  });

  test("an absolute bun binary is detected", () => {
    expect(isBunTestCommand(["/usr/bin/bun", "test"])).toBe(true);
  });

  test("a node test command is rejected", () => {
    expect(isBunTestCommand(["node", "test"])).toBe(false);
  });

  test("a bun run command is rejected", () => {
    expect(isBunTestCommand(["bun", "run", "test"])).toBe(false);
  });

  test("an empty command is rejected", () => {
    expect(isBunTestCommand([])).toBe(false);
  });
});

describe("buildPlan", () => {
  test("covered sites select tests and use the selected-test timeout", async () => {
    const root = tempProject();

    try {
      await Bun.write(join(root, "a.test.ts"), "test('x', () => {});\n");

      const coverage = new CoverageIndex(
        root,
        new Map([["src/t.ts", new Map([[2, ["a.test.ts"]]])]]),
        new Map([["a.test.ts", 400]]),
      );

      const plan = await buildPlan({
        root,
        filePath: "src/t.ts",
        originalSource: "a\nb\n",
        testCommand: ["bun", "test", "--bail=4", "src"],
        timeoutMs: 9999,
        timeoutFactor: 2,
        coverage,
        site: site("src/t.ts", 2, 3),
        sourceHash: "source",
        testHashes: new Map(),
      });

      expect(plan).toEqual({
        command: ["bun", "test", "--bail=1", "a.test.ts"],
        timeoutMs: computeTimeoutMs(400, 2),
        uncovered: false,
        key: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("hashTests", () => {
  test("file hashes are memoized", async () => {
    const root = tempProject();

    try {
      await Bun.write(join(root, "a.test.ts"), "one\n");

      const memo = new Map<string, string>();

      const first = await hashTests(root, ["a.test.ts"], memo);

      await Bun.write(join(root, "a.test.ts"), "two\n");

      const second = await hashTests(root, ["a.test.ts"], memo);

      expect(second).toBe(first);
      expect(memo.get("a.test.ts")).toBeDefined();

      const missing = await hashTests(root, ["nope.test.ts"], new Map());

      expect(missing).toHaveLength(64);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("writeMutant", () => {
  test("a non-file source and an unwritable destination are FileErrors", async () => {
    const root = tempProject();

    try {
      const dir = join(root, "dir");

      mkdirSync(dir);

      await Promise.resolve(
        expect(writeMutant(dir, join(root, "out.ts"), "x")).rejects.toMatchObject({
          _tag: "FileError",
        }),
      );

      await Promise.resolve(
        expect(
          writeMutant(join(root, "missing.ts"), join(root, "out.ts"), "x"),
        ).rejects.toMatchObject({ _tag: "FileError" }),
      );

      const src = join(root, "src.ts");

      await Bun.write(src, "x");

      await Promise.resolve(
        expect(writeMutant(src, dir, "x")).rejects.toMatchObject({ _tag: "FileError" }),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("restoreFile", () => {
  test("a failed write is a RestoreError", async () => {
    const root = tempProject();

    try {
      const dir = join(root, "dir");

      mkdirSync(dir);

      await Promise.resolve(
        expect(restoreFile(dir, "x", "reported.ts")).rejects.toMatchObject({
          _tag: "RestoreError",
        }),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("fromStored", () => {
  const target = site("src/t.ts", 0, 4);

  test("a killed result keeps its exit code", () => {
    expect(fromStored(target, { status: "killed", exitCode: 7 }).outcome).toEqual({
      status: "killed",
      exitCode: 7,
    });
  });

  test("a timeout result keeps its timeout", () => {
    expect(fromStored(target, { status: "timeout", timeoutMs: 100 }).outcome).toEqual({
      status: "timeout",
      timeoutMs: 100,
    });
  });

  test("an error result keeps its message", () => {
    expect(fromStored(target, { status: "error", message: "boom" }).outcome).toEqual({
      status: "error",
      message: "boom",
    });
  });
});

describe("prepareMutationRun", () => {
  test("a non-bun command runs a baseline with no coverage", async () => {
    const opts = parsedCli({
      testCommand: ["bun", "-e", "process.exit(0)"],
      concurrency: 1,
    });

    const [durationMs, coverage] = await Effect.runPromise(prepareMutationRun(opts));

    expect(durationMs).toBeGreaterThanOrEqual(0);
    expect(coverage).toBeUndefined();
  });

  test("a bun test command collects coverage in the project root", async () => {
    const root = await tinyTestProject();

    const cwd = process.cwd();

    process.chdir(root);

    try {
      const opts = parsedCli({
        testCommand: ["bun", "test", "a.test.ts"],
        concurrency: 1,
      });

      const prepared = await Effect.runPromise(prepareMutationRun(opts));

      expect(prepared[0]).toBe(0);
      expect(Object.keys(prepared[1]?.snapshot().lines() ?? {})).toContain("src/target.ts");
    } finally {
      process.chdir(cwd);

      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a coverage failure is lifted into BaselineFailedError", async () => {
    const root = await tinyTestProject();

    const cwd = process.cwd();

    process.chdir(root);

    try {
      const opts = parsedCli({
        testCommand: ["bun", "test", "does-not-exist.test.ts"],
        concurrency: 1,
      });

      const failure = await Effect.runPromise(Effect.flip(prepareMutationRun(opts)));

      expect(failure._tag).toBe("BaselineFailedError");
    } finally {
      process.chdir(cwd);

      rmSync(root, { recursive: true, force: true });
    }
  });
});
