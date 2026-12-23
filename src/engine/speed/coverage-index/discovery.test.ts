import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
