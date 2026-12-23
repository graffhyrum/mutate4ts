import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addHit,
  coverageDirectory,
  coverageFailed,
  discoverTestFiles,
  freezeHits,
  splitRoundRobin,
} from "./discovery.ts";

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

describe("coverageDirectory", () => {
  test("a missing bunfig defaults to coverage", async () => {
    expect(await coverageDirectory(root)).toBe("coverage");
  });

  test("a quoted coverageDir is read from bunfig", async () => {
    await Bun.write(join(root, "bunfig.toml"), '[test]\ncoverageDir = "cov"\n');

    expect(await coverageDirectory(root)).toBe("cov");
  });

  test("an unquoted coverageDir is read from bunfig", async () => {
    await Bun.write(join(root, "bunfig.toml"), "[test]\ncoverageDir = cov\n");

    expect(await coverageDirectory(root)).toBe("cov");
  });

  test("an empty coverageDir falls back to coverage", async () => {
    await Bun.write(join(root, "bunfig.toml"), '[test]\ncoverageDir = ""\n');

    expect(await coverageDirectory(root)).toBe("coverage");
  });
});

describe("coverageFailed", () => {
  test("a timeout is a failure", () => {
    expect(coverageFailed(0, true, " 0 fail\n")).toBe(true);
  });

  test("exit 0 is not a failure", () => {
    expect(coverageFailed(0, false, " 1 fail\n")).toBe(false);
  });

  test("a non-zero exit with 0 fail is not a failure", () => {
    expect(coverageFailed(1, false, " 2 pass\n 0 fail\n")).toBe(false);
  });

  test("a non-zero exit with a fail count is a failure", () => {
    expect(coverageFailed(1, false, " 1 pass\n 1 fail\n")).toBe(true);
  });

  test("a non-zero exit with no fail line is a failure", () => {
    expect(coverageFailed(1, false, "crashed\n")).toBe(true);
  });

  test("ANSI color around the fail count is ignored", () => {
    expect(coverageFailed(1, false, "\u001b[32m 0 fail\u001b[0m\n")).toBe(false);
  });

  test("the last fail count wins", () => {
    expect(coverageFailed(1, false, " 1 fail\n 0 fail\n")).toBe(false);
  });
});

describe("splitRoundRobin", () => {
  test("files rotate across workers", () => {
    expect(splitRoundRobin(["a", "b", "c", "d"], 2)).toEqual([
      ["a", "c"],
      ["b", "d"],
    ]);
  });

  test("extra workers stay empty", () => {
    expect(splitRoundRobin(["a"], 3)).toEqual([["a"], [], []]);
  });
});

describe("addHit and freezeHits", () => {
  test("hits from two tests freeze as a sorted covering list", () => {
    const hits = new Map<string, Map<number, Set<string>>>();

    addHit(hits, "src/t.ts", new Set([2, 3]), "b.test.ts");

    addHit(hits, "src/t.ts", new Set([2]), "a.test.ts");

    const frozen = freezeHits(hits);

    expect(frozen.get("src/t.ts")?.get(2)).toEqual(["a.test.ts", "b.test.ts"]);
    expect(frozen.get("src/t.ts")?.get(3)).toEqual(["b.test.ts"]);
  });
});
