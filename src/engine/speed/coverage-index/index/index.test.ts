import { describe, expect, test } from "bun:test";
import { CoverageIndex } from "./index.ts";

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
    const durations = new CoverageIndex(
      "/project",
      new Map(),
      new Map([
        ["src/a.test.ts", 120],
        ["src/b.test.ts", 80],
      ]),
    );

    expect(durations.totalDurationMs()).toBe(200);
  });

  describe("durationMs", () => {
    test("the budget sums the selected test durations", () => {
      expect(index.durationMs(["src/a.test.ts"])).toBe(120);
    });
  });
});
