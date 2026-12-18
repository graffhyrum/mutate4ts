import { test, expect, describe, beforeAll, afterAll, spyOn } from "bun:test";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { buildMultiFileProgram } from "./run.ts";
import { emitOutput, filterReportedViolations, finalizeRun } from "./output.ts";
import { parsedCli, type ParsedCli } from "../options/options.ts";
import { createAggregatedRun, mergeResults, recordFileResults } from "../../engine/score/count.ts";
import { buildQualityReport } from "../../file-contract/report/quality-report.ts";
import { mutationResult, type MutationOutcome } from "../../engine/score/result.ts";
import { mutationSite } from "../../mutations/types.ts";
import { mutationSpan } from "../../engine/ast/span.ts";

function fakeResult(filePath: string, outcome: MutationOutcome) {
  return mutationResult({
    site: mutationSite({
      filePath,
      line: 1,
      column: 1,
      description: "d",
      originalText: "t",
      mutatedText: "f",
      span: mutationSpan(0, 1),
      category: { kind: "literal", from: "true", to: "false" },
    }),
    outcome,
    durationMs: 1,
    testOutput: "",
  });
}

describe("cli-run helpers", () => {
  test("filterReportedViolations keeps only selected keys", () => {
    const violations = new Map([
      ["a.ts", 1],
      ["b.ts", 2],
    ]);

    const filtered = filterReportedViolations(violations, new Set(["a.ts"]));

    expect([...filtered.entries()]).toEqual([["a.ts", 1]]);

    const missing = filterReportedViolations(new Map(), new Set(["missing.ts"]));

    expect(missing.get("missing.ts")).toBe(0);
  });

  test("emitOutput writes json report", () => {
    const report = buildQualityReport(new Map([["a.ts", 0]]), null, 0);
    const write = spyOn(process.stdout, "write");
    let capturedWrite = "";

    try {
      emitOutput(
        {
          report: "json",
        } as never,
        report,
        createAggregatedRun(),
      );
    } finally {
      capturedWrite = write.mock.calls.map((call) => String(call[0])).join("");

      write.mockRestore();
    }

    expect(capturedWrite).toContain("quality-report/v1");
  });

  test("buildMultiFileProgram handles empty file list", async () => {
    const agg = await Effect.runPromise(
      buildMultiFileProgram(
        parsedCli({
          testCommand: ["true"],
          report: "json",
          lines: undefined,
          verbose: false,
          timeoutFactor: 2,
        }),
        [],
      ),
    );

    expect(agg.allResults).toEqual([]);
  });

  test("buildMultiFileProgram runs a single fixture file", async () => {
    await Effect.runPromise(
      buildMultiFileProgram(
        parsedCli({
          testCommand: ["true"],
          report: "json",
          lines: [2],
          verbose: false,
          timeoutFactor: 2,
        }),
        ["test/fixtures/sample.ts"],
      ),
    );
  });

  test("finalizeRun without baseline fails on survivors", async () => {
    const agg = createAggregatedRun();

    mergeResults(agg.violationsByFile, "a.ts", [fakeResult("a.ts", { status: "survived" })]);

    const result = await finalizeRun(
      {
        report: "json",
        seed: false,
        updateBaseline: false,
        baselinePath: ".quality/x.json",
      } as ParsedCli,
      null,
      false,
      agg,
      ["a.ts"],
    );

    expect(result).toBe(1);
  });

  describe("finalizeRun with baseline file", () => {
    let dir: string;

    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), "m4t-finalize-"));

      mkdirSync(join(dir, ".quality"), { recursive: true });

      writeFileSync(
        join(dir, ".quality/mutate4ts-baseline.json"),
        `${JSON.stringify({ version: 1, files: { "a.ts": 2 } }, null, 2)}\n`,
      );
    });

    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    test("allows stored survivors", async () => {
      const cwd = process.cwd();

      process.chdir(dir);

      const agg = createAggregatedRun();

      agg.violationsByFile.set("a.ts", 1);

      try {
        const result = await finalizeRun(
          {
            report: "json",
            seed: false,
            updateBaseline: false,
            baselinePath: ".quality/mutate4ts-baseline.json",
          } as ParsedCli,
          { version: 1, files: { "a.ts": 2 } },
          false,
          agg,
          ["a.ts"],
        );

        expect(result).toBe(0);
      } finally {
        process.chdir(cwd);
      }
    });

    test("seed writes a new baseline file", async () => {
      const cwd = process.cwd();

      process.chdir(dir);

      rmSync(join(dir, ".quality/mutate4ts-baseline.json"));

      const agg = createAggregatedRun();

      agg.violationsByFile.set("a.ts", 1);

      const write = spyOn(process.stdout, "write");
      const written = () => write.mock.calls.map((call) => String(call[0])).join("");

      try {
        const result = await finalizeRun(
          {
            report: "json",
            seed: true,
            updateBaseline: false,
            baselinePath: ".quality/mutate4ts-baseline.json",
          } as ParsedCli,
          null,
          true,
          agg,
          ["a.ts"],
        );

        expect(result).toBe(0);
        expect(readFileSync(".quality/mutate4ts-baseline.json", "utf8")).toContain('"a.ts": 1');

        const report = JSON.parse(written()) as {
          ok: boolean;
          exitCode: number;
          files: { status: string; baseline: number }[];
        };

        expect(report.ok).toBe(true);
        expect(report.exitCode).toBe(0);
        expect(report.files[0]?.status).toBe("ok");
        expect(report.files[0]?.baseline).toBe(1);
      } finally {
        write.mockRestore();

        process.chdir(cwd);
      }
    });

    test("seed exits 3 when mutants errored", async () => {
      const agg = createAggregatedRun();

      recordFileResults(agg, "a.ts", [fakeResult("a.ts", { status: "error", message: "e" })]);

      const baselinePath = join(dir, ".quality/seed-error-baseline.json");

      const result = await finalizeRun(
        {
          report: "json",
          seed: true,
          updateBaseline: false,
          baselinePath,
        } as ParsedCli,
        null,
        true,
        agg,
        ["a.ts"],
      );

      expect(result).toBe(3);
    });

    test("shrinks baseline on update", async () => {
      const cwd = process.cwd();

      process.chdir(dir);

      const agg = createAggregatedRun();

      agg.violationsByFile.set("a.ts", 1);

      try {
        const result = await finalizeRun(
          {
            report: "json",
            seed: false,
            updateBaseline: true,
            baselinePath: ".quality/mutate4ts-baseline.json",
          } as ParsedCli,
          { version: 1, files: { "a.ts": 2 } },
          false,
          agg,
          ["a.ts"],
        );

        expect(result).toBe(0);
        expect(readFileSync(".quality/mutate4ts-baseline.json", "utf8")).toContain('"a.ts": 1');
      } finally {
        process.chdir(cwd);
      }
    });
  });

  test("emitOutput prints multi-file human reports", () => {
    const agg = createAggregatedRun();

    agg.perFileResults.set("a.ts", [fakeResult("a.ts", { status: "killed", exitCode: 0 })]);

    agg.perFileResults.set("b.ts", [fakeResult("b.ts", { status: "killed", exitCode: 0 })]);

    agg.perFileResults.set("empty.ts", []);

    const log = spyOn(console, "log");
    let capturedLog = "";

    const captureLog = () => {
      capturedLog = log.mock.calls.map((args) => args.join(" ")).join("\n");
    };

    try {
      emitOutput({ report: "human" } as ParsedCli, buildQualityReport(new Map(), null, 0), agg);
    } finally {
      captureLog();

      log.mockRestore();
    }

    expect(capturedLog).toContain("=== a.ts ===");
    expect(capturedLog).not.toContain("=== empty.ts ===");

    const single = createAggregatedRun();

    single.perFileResults.set("only.ts", [
      fakeResult("only.ts", { status: "killed", exitCode: 0 }),
    ]);

    const singleLog = spyOn(console, "log");
    let capturedSingle = "";

    try {
      emitOutput({ report: "human" } as ParsedCli, buildQualityReport(new Map(), null, 0), single);
    } finally {
      capturedSingle = singleLog.mock.calls.map((args) => args.join(" ")).join("\n");

      singleLog.mockRestore();
    }

    expect(capturedSingle).not.toContain("===");
  });

  test("emitOutput prints multi-file reports in target order", () => {
    const agg = createAggregatedRun();

    agg.perFileResults.set("b.ts", [fakeResult("b.ts", { status: "killed", exitCode: 0 })]);

    agg.perFileResults.set("a.ts", [fakeResult("a.ts", { status: "killed", exitCode: 0 })]);

    const log = spyOn(console, "log");
    let capturedLog = "";

    const captureLog = () => {
      capturedLog = log.mock.calls.map((args) => args.join(" ")).join("\n");
    };

    try {
      emitOutput({ report: "human" } as ParsedCli, buildQualityReport(new Map(), null, 0), agg, [
        "a.ts",
        "b.ts",
      ]);
    } finally {
      captureLog();

      log.mockRestore();
    }

    expect(capturedLog.match(/=== \w+\.ts ===/g)).toEqual(["=== a.ts ===", "=== b.ts ==="]);
  });

  test("buildMultiFileProgram supports verbose human output", async () => {
    const log = spyOn(console, "log");
    let capturedLog = "";

    const captureLog = () => {
      capturedLog = log.mock.calls.map((args) => args.join(" ")).join("\n");
    };

    try {
      await Effect.runPromise(
        buildMultiFileProgram(
          parsedCli({
            testCommand: ["bun", "-e", "process.exit(0)"],
            report: "human",
            lines: [2],
            verbose: true,
            timeoutFactor: 2,
          }),
          ["test/fixtures/sample.ts"],
        ),
      );
    } finally {
      captureLog();

      log.mockRestore();
    }

    expect(capturedLog).toContain("Mutation Score");
  });

  test("verbose human output reports every file", async () => {
    const log = spyOn(console, "log");
    let capturedLog = "";

    const captureLog = () => {
      capturedLog = log.mock.calls.map((args) => args.join(" ")).join("\n");
    };

    try {
      await Effect.runPromise(
        buildMultiFileProgram(
          parsedCli({
            testCommand: ["true"],
            report: "human",
            lines: [2],
            verbose: true,
            timeoutFactor: 2,
          }),
          ["test/fixtures/sample.ts", "test/fixtures/unary.ts"],
        ),
      );
    } finally {
      captureLog();

      log.mockRestore();
    }

    expect(capturedLog).toContain("Mutation Score");
  });

  test("finalizeRun blocks baseline update when violations increase", async () => {
    const agg = createAggregatedRun();

    agg.violationsByFile.set("a.ts", 5);

    const baselinePath = join(tmpdir(), `m4t-block-${process.pid}.json`);
    const write = spyOn(process.stdout, "write");
    const written = () => write.mock.calls.map((call) => String(call[0])).join("");

    try {
      const result = await finalizeRun(
        {
          report: "json",
          seed: false,
          updateBaseline: true,
          baselinePath,
        } as ParsedCli,
        { version: 1, files: { "a.ts": 1 } },
        false,
        agg,
        ["a.ts"],
      );

      expect(result).toBe(1);
      expect(written()).toContain('"exitCode":1');
      expect(written()).toContain('"ok":false');
      expect(existsSync(baselinePath)).toBe(false);
    } finally {
      write.mockRestore();
    }
  });

  test("buildMultiFileProgram skips empty mutation sites", async () => {
    const agg = await Effect.runPromise(
      buildMultiFileProgram(
        parsedCli({
          testCommand: ["true"],
          report: "json",
          lines: [9999],
          verbose: false,
          timeoutFactor: 2,
        }),
        ["test/fixtures/sample.ts"],
      ),
    );

    expect(agg.violationsByFile.get("test/fixtures/sample.ts")).toBe(0);
  });

  test("a file with one mutation site is still mutated", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m4t-one-site-"));
    const file = join(dir, "one.ts");

    writeFileSync(file, "export function ready(x: number): number {\n  return x;\n}\n");

    const log = spyOn(console, "log");
    let capturedLog = "";

    const captureLog = () => {
      capturedLog = log.mock.calls.map((args) => args.join(" ")).join("\n");
    };

    try {
      await Effect.runPromise(
        buildMultiFileProgram(
          parsedCli({
            testCommand: ["true"],
            report: "human",
            lines: undefined,
            verbose: false,
            timeoutFactor: 2,
          }),
          [file],
        ),
      );
    } finally {
      captureLog();

      log.mockRestore();

      rmSync(dir, { recursive: true, force: true });
    }

    const text = capturedLog;

    expect(text).toContain("Mutation Score");
    expect(text).toContain("[1/1] SURVIVED");
    expect(text).toMatch(/\[1\/1\] SURVIVED .*one\.ts/);
  });

  test("json output does not print the human report", async () => {
    const log = spyOn(console, "log");
    let capturedLog = "";

    const captureLog = () => {
      capturedLog = log.mock.calls.map((args) => args.join(" ")).join("\n");
    };

    try {
      await Effect.runPromise(
        buildMultiFileProgram(
          parsedCli({
            testCommand: ["true"],
            report: "json",
            lines: [2],
            verbose: false,
            timeoutFactor: 2,
          }),
          ["test/fixtures/sample.ts"],
        ),
      );
    } finally {
      captureLog();

      log.mockRestore();
    }

    expect(capturedLog).toBe("");
  });
});
