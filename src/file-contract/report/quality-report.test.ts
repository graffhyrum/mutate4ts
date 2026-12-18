import { test, expect, describe } from "bun:test";
import {
  baselineWouldFail,
  buildQualityReport,
  formatQualityReportJson,
} from "./quality-report.ts";
import { QUALITY_REPORT_SCHEMA } from "./quality.ts";
import {
  reportFailedTotal,
  reportFileCount,
  reportFirstPath,
  reportViolationTotal,
} from "./stats.ts";

describe("buildQualityReport", () => {
  test("a count within its baseline passes with the tool's exit code", () => {
    const report = buildQualityReport(
      new Map([["a.ts", 1]]),
      { version: 1, files: { "a.ts": 2 } },
      3,
    );

    expect(report).toEqual({
      schema: QUALITY_REPORT_SCHEMA,
      tool: "mutate4ts",
      exitCode: 3,
      ok: false,
      files: [{ path: "a.ts", violations: 1, baseline: 2, status: "ok" }],
      totals: { files: 1, violations: 1, failed: 0 },
    });
  });

  test("a count above its baseline fails with exit 1", () => {
    const report = buildQualityReport(
      new Map([["a.ts", 5]]),
      { version: 1, files: { "a.ts": 1 } },
      1,
    );

    expect(report).toEqual({
      schema: QUALITY_REPORT_SCHEMA,
      tool: "mutate4ts",
      exitCode: 1,
      ok: false,
      files: [{ path: "a.ts", violations: 5, baseline: 1, status: "fail" }],
      totals: { files: 1, violations: 5, failed: 1 },
    });
  });

  test("the first file follows path order", () => {
    const report = buildQualityReport(
      new Map([
        ["b.ts", 1],
        ["a.ts", 3],
      ]),
      { version: 1, files: { "a.ts": 1, "b.ts": 2 } },
      0,
    );

    expect(reportFirstPath(report)).toBe("a.ts");
  });

  test("a full scan counts both files", () => {
    const report = buildQualityReport(
      new Map([
        ["b.ts", 1],
        ["a.ts", 3],
      ]),
      { version: 1, files: { "a.ts": 1, "b.ts": 2 } },
      0,
    );

    expect(reportFileCount(report)).toBe(2);
  });

  test("a file above its baseline is failed", () => {
    const report = buildQualityReport(
      new Map([
        ["b.ts", 1],
        ["a.ts", 3],
      ]),
      { version: 1, files: { "a.ts": 1, "b.ts": 2 } },
      0,
    );

    expect(reportFailedTotal(report)).toBe(1);
  });

  test("totals sum violations across files", () => {
    const report = buildQualityReport(
      new Map([
        ["b.ts", 1],
        ["a.ts", 3],
      ]),
      { version: 1, files: { "a.ts": 1, "b.ts": 2 } },
      0,
    );

    expect(reportViolationTotal(report)).toBe(4);
  });
});

describe("baselineWouldFail", () => {
  test("a count above its baseline fails", () => {
    expect(
      baselineWouldFail(new Map([["a.ts", 5]]), { version: 1, files: { "a.ts": 1 } }, ["a.ts"]),
    ).toBe(true);
  });

  test("a count at its baseline passes", () => {
    expect(
      baselineWouldFail(new Map([["b.ts", 0]]), { version: 1, files: { "b.ts": 0 } }, ["b.ts"]),
    ).toBe(false);
  });
});

describe("formatQualityReportJson", () => {
  test("the report is one JSON line ending in a newline", () => {
    const report = buildQualityReport(new Map([["a.ts", 1]]), null, 0);

    expect(formatQualityReportJson(report)).toEqual(`${JSON.stringify(report)}\n`);
  });
});
