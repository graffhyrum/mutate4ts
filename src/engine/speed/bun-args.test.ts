import { describe, expect, test } from "bun:test";
import {
  bailCommand,
  coverageArgv,
  isBunTestCommand,
  selectedTestCommand,
  testPositionals,
} from "./bun-args.ts";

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

  test("a bail flag with an equals value preserves following positionals", () => {
    expect(bailCommand(["bun", "test", "--bail=3", "src"])).toEqual([
      "bun",
      "test",
      "--bail=1",
      "src",
    ]);
  });
});

describe("isBunTestCommand", () => {
  test("a bare bun test command is detected", () => {
    expect(isBunTestCommand(["bun", "test", "a.test.ts"])).toBe(true);
  });

  test("an absolute bun binary is detected", () => {
    expect(isBunTestCommand(["/usr/bin/bun", "test"])).toBe(true);
  });

  test("a Windows bun binary is detected", () => {
    expect(isBunTestCommand(["C:\\tools\\bun", "test"])).toBe(true);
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
