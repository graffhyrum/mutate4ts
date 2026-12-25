import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectCoverage } from "./collect.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mutate4ts-collect-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("collectCoverage", () => {
  test("a custom coverageDir still maps covering tests", async () => {
    await writeCoveredProject(root, "cov");

    const index = await collectCoverage({
      projectRoot: root,
      command: ["bun", "test", "pick.test.ts"],
      concurrency: 1,
      noCache: true,
    });

    expect(index.coveringTests("src/pick.ts", [2])).toEqual(["pick.test.ts"]);
  });

  test("dotted TOML coverage settings still map covering tests", async () => {
    await writeCoveredProject(root, null);

    await Bun.write(
      join(root, "bunfig.toml"),
      ["test.coverage = true", 'test.coverageDir = "cov"', ""].join("\n"),
    );

    const index = await collectCoverage({
      projectRoot: root,
      command: ["bun", "test", "pick.test.ts"],
      concurrency: 1,
      noCache: true,
    });

    expect(index.coveringTests("src/pick.ts", [2])).toEqual(["pick.test.ts"]);
  });

  test("a missing bunfig still maps covering tests from the default coverage dir", async () => {
    await writeCoveredProject(root, null);

    const index = await collectCoverage({
      projectRoot: root,
      command: ["bun", "test", "pick.test.ts"],
      concurrency: 1,
      noCache: true,
    });

    expect(index.coveringTests("src/pick.ts", [2])).toEqual(["pick.test.ts"]);
  });

  test("a passing suite under a high coverage threshold still collects", async () => {
    await writeCoveredProject(root, "cov", 0.95);

    const index = await collectCoverage({
      projectRoot: root,
      command: ["bun", "test", "pick.test.ts"],
      concurrency: 1,
      noCache: true,
    });

    expect(index.coveringTests("src/pick.ts", [2])).toEqual(["pick.test.ts"]);
  });

  test("nested source coverage is kept and root coverage output is skipped", async () => {
    mkdirSync(join(root, "src", "coverage"), { recursive: true });

    mkdirSync(join(root, "coverage"), { recursive: true });

    await Bun.write(join(root, "src", "target.ts"), "export const value = 1;\n");

    await Bun.write(
      join(root, "src", "coverage", "nested.test.ts"),
      [
        'import { test, expect } from "bun:test";',
        'import { value } from "../target";',
        'test("value", () => { expect(value).toBe(1); });',
        "",
      ].join("\n"),
    );

    await Bun.write(join(root, "coverage", "ignored.test.ts"), "throw new Error('not a test');\n");

    const index = await collectCoverage({
      projectRoot: root,
      command: ["bun", "test"],
      concurrency: 1,
    });

    expect(index.coveringTests("src/target.ts", [1])).toContain("src/coverage/nested.test.ts");
  });

  test("per-file hits select covering tests for each line", async () => {
    await writeTinyProject(root);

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
  });

  test("a missing test executable is reported as a spawn error", async () => {
    await writeTinyProject(root);

    await Promise.resolve(
      expect(
        collectCoverage({
          projectRoot: root,
          command: ["mutate4ts-missing-test-executable"],
          concurrency: 1,
        }),
      ).rejects.toThrow("could not run mutate4ts-missing-test-executable"),
    );
  });

  test("no positionals discover every test file", async () => {
    await writeTinyProject(root);

    const index = await collectCoverage({
      projectRoot: root,
      command: ["bun", "test"],
      concurrency: 1,
    });

    const covering = index.coveringTests("src/target.ts", [2]);

    expect(covering).toContain("a.test.ts");
    expect(covering).toContain("b.test.ts");
    expect(index.durationMs(["a.test.ts", "b.test.ts"])).toBeGreaterThan(0);
  });

  test("a failing test file fails the coverage pass", async () => {
    await writeCoveredProject(root, "cov");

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
          noCache: true,
        }),
      ).rejects.toMatchObject({ _tag: "BaselineFailedError" }),
    );
  });

  test("a commented-out coverageDir does not hide the real one", async () => {
    await writeCoveredProject(root, "cov");

    await Bun.write(
      join(root, "bunfig.toml"),
      ["[test]", "coverage = true", "# coverageDir = other", 'coverageDir = "cov" # note', ""].join(
        "\n",
      ),
    );

    const index = await collectCoverage({
      projectRoot: root,
      command: ["bun", "test", "pick.test.ts"],
      concurrency: 1,
      noCache: true,
    });

    expect(index.coveringTests("src/pick.ts", [2])).toEqual(["pick.test.ts"]);
  });

  test("two workers still attribute each covering test", async () => {
    await writeCoveredProject(root, "cov");

    await Bun.write(
      join(root, "other.test.ts"),
      [
        'import { test, expect } from "bun:test";',
        'import { pick } from "./src/pick";',
        'test("other", () => { expect(pick(false)).toBe(0); });',
        "",
      ].join("\n"),
    );

    const index = await collectCoverage({
      projectRoot: root,
      command: ["bun", "test", "pick.test.ts", "other.test.ts"],
      concurrency: 2,
      noCache: true,
    });

    expect(index.coveringTests("src/pick.ts", [2])).toEqual(["other.test.ts", "pick.test.ts"]);
    expect(index.coveringTests("src/pick.ts", [3])).toEqual(["other.test.ts"]);
  });
});

async function writeCoveredProject(dir: string, coverageDir: string | null, threshold = 0) {
  mkdirSync(join(dir, "src"), { recursive: true });

  if (coverageDir !== null) {
    await Bun.write(
      join(dir, "bunfig.toml"),
      [
        "[test]",
        "coverage = true",
        `coverageThreshold = ${threshold}`,
        `coverageDir = "${coverageDir}"`,
        "",
      ].join("\n"),
    );
  }

  await Bun.write(
    join(dir, "src", "pick.ts"),
    [
      "export function pick(flag: boolean): number {",
      "  if (flag) return 1;",
      "  return 0;",
      "}",
      "",
    ].join("\n"),
  );

  await Bun.write(
    join(dir, "pick.test.ts"),
    [
      'import { test, expect } from "bun:test";',
      'import { pick } from "./src/pick";',
      'test("true", () => { expect(pick(true)).toBe(1); });',
      "",
    ].join("\n"),
  );
}

async function writeTinyProject(dir: string) {
  mkdirSync(join(dir, "src"), { recursive: true });

  await Bun.write(
    join(dir, "bunfig.toml"),
    ["[test]", "coverage = true", "coverageThreshold = 0.95", 'coverageDir = "cov"', ""].join("\n"),
  );

  await Bun.write(
    join(dir, "src", "target.ts"),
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
      join(dir, name),
      [
        'import { test, expect } from "bun:test";',
        'import { pick } from "./src/target";',
        `test("branch", () => { expect(${call}); });`,
        "",
      ].join("\n"),
    );
  }
}
