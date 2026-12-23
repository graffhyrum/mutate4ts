import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectCoverage } from "./collect.ts";
import { discoverTestFiles } from "./discovery.ts";

let root: string;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "mutate4ts-discovery-"));

  mkdirSync(join(root, "src"), { recursive: true });

  mkdirSync(join(root, "src", "coverage"), { recursive: true });

  mkdirSync(join(root, "coverage"), { recursive: true });

  mkdirSync(join(root, "node_modules"), { recursive: true });

  mkdirSync(join(root, ".git"), { recursive: true });

  mkdirSync(join(root, "dist"), { recursive: true });

  await Bun.write(join(root, "a.test.ts"), "test('a', () => {});\n");

  await Bun.write(join(root, "b.spec.ts"), "test('b', () => {});\n");

  await Bun.write(join(root, "src", "c_test.ts"), "test('c', () => {});\n");

  await Bun.write(join(root, "src", "coverage", "nested.test.ts"), "test('n', () => {});\n");

  await Bun.write(join(root, "src", "target.ts"), "export const n = 1;\n");

  await Bun.write(join(root, "coverage", "ignored.test.ts"), "throw new Error('no');\n");

  await Bun.write(join(root, "node_modules", "pkg.test.ts"), "throw new Error('no');\n");

  await Bun.write(join(root, ".git", "hook.test.ts"), "throw new Error('no');\n");

  await Bun.write(join(root, "dist", "out.test.ts"), "throw new Error('no');\n");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("discoverTestFiles", () => {
  test("no positionals keep nested coverage tests and skip generated trees", async () => {
    expect(await discoverTestFiles(root, ["bun", "test"])).toEqual([
      "a.test.ts",
      "b.spec.ts",
      "src/c_test.ts",
      "src/coverage/nested.test.ts",
    ]);
  });

  test("a file positional selects that test", async () => {
    expect(await discoverTestFiles(root, ["bun", "test", "a.test.ts"])).toEqual(["a.test.ts"]);
  });

  test("a directory positional selects tests under that directory", async () => {
    expect(await discoverTestFiles(root, ["bun", "test", "src"])).toEqual([
      "src/c_test.ts",
      "src/coverage/nested.test.ts",
    ]);
  });

  test("a missing positional falls back to a substring match", async () => {
    expect(await discoverTestFiles(root, ["bun", "test", "nested"])).toEqual([
      "src/coverage/nested.test.ts",
    ]);
  });

  test("value flags are not treated as paths", async () => {
    expect(
      await discoverTestFiles(root, ["bun", "test", "--timeout", "5000", "a.test.ts"]),
    ).toEqual(["a.test.ts"]);
  });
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
