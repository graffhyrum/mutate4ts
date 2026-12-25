import { describe, test, expect, spyOn } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Fiber } from "effect";
import { FileError } from "../../engine/io/file-ops.ts";
import * as baselineTransform from "../../file-contract/baseline/transform.ts";
import * as cliRun from "./run.ts";
import { runFromArgv, runMain } from "./run.ts";
import { registerMutationInterrupt } from "./interrupt.ts";
import { runScanMode } from "./scan-mode.ts";
import { main } from "../../index.ts";
import { parsedCli, type ParsedCli } from "../options/options.ts";
import { scanFile } from "../../engine/run/scan/scan.ts";

describe("cli-run entrypoints", () => {
  test("runScanMode prints sites for one file", async () => {
    const log = spyOn(console, "log");
    let capturedLog = "";

    const captureLog = () => {
      capturedLog = log.mock.calls.map((args) => args.join(" ")).join("\n");
    };

    try {
      await runScanMode({ lines: undefined } as ParsedCli, ["test/fixtures/sample.ts"]);
    } finally {
      captureLog();

      log.mockRestore();
    }

    expect(capturedLog).toContain("mutation sites");
    expect(capturedLog).not.toContain("across");
  });

  test("runFromArgv requires baseline for update", async () => {
    const error = spyOn(console, "error");

    try {
      const code = await runFromArgv([
        "bun",
        "mutate4ts",
        "--update-baseline",
        "--report",
        "json",
        "--baseline",
        ".quality/does-not-exist-baseline.json",
      ]);

      expect(code).toBe(2);
    } finally {
      error.mockRestore();
    }
  });

  test("runFromArgv rejects invalid seed usage", async () => {
    const error = spyOn(console, "error");
    const errors = () => error.mock.calls.map((args) => args.join(" "));

    try {
      const code = await runFromArgv(["bun", "mutate4ts", "--seed", "--files", "a.ts"]);

      expect(code).toBe(2);
      expect(errors().join("\n")).toContain("--seed");
      expect(errors().join("\n")).toContain("Usage:");
    } finally {
      error.mockRestore();
    }
  });

  test("runMain scan mode resolves scoped targets", async () => {
    const log = spyOn(console, "log");
    let capturedLog = "";

    const captureLog = () => {
      capturedLog = log.mock.calls.map((args) => args.join(" ")).join("\n");
    };

    try {
      await runMain(
        parsedCli({
          testCommand: ["true"],
          scan: true,
          lines: undefined,
          filesFlags: ["test/fixtures/sample.ts"],
        }),
      );
    } finally {
      captureLog();

      log.mockRestore();
    }

    expect(capturedLog).toContain("mutation sites");
  });

  test("runMain completes scoped json mutation run", async () => {
    const code = await runMain(
      parsedCli({
        scan: false,
        testCommand: ["bun", "-e", "process.exit(0)"],
        lines: [2],
        verbose: false,
        timeoutFactor: 2,
        filesFlags: ["test/fixtures/sample.ts"],
        filesFrom: undefined,
        renamesFrom: undefined,
        report: "json",
        baselinePath: ".quality/mutate4ts-baseline.json",
        updateBaseline: false,
        seed: false,
        legacySourceFile: undefined,
      }),
    );

    expect(code).toBe(1);
  });

  test("runMain returns a failing code when mutation pipeline fails", async () => {
    const err = spyOn(console, "error");
    const errors = () => err.mock.calls.map((args) => args.join(" "));

    try {
      const code = await runMain(
        parsedCli({
          scan: false,
          testCommand: ["true"],
          lines: [2],
          verbose: false,
          timeoutFactor: 2,
          filesFlags: ["test/fixtures/sample.ts"],
          filesFrom: undefined,
          renamesFrom: undefined,
          report: "human",
          baselinePath: ".quality/mutate4ts-baseline.json",
          updateBaseline: false,
          seed: false,
          legacySourceFile: undefined,
        }),
        () => Effect.fail(new FileError({ path: "x.ts", cause: new Error("boom") })),
      );

      expect(code).toBeGreaterThan(0);
      expect(errors().join("\n")).toContain("x.ts");
    } finally {
      err.mockRestore();
    }
  });

  test("runScanMode lists multiple fixture files", async () => {
    const log = spyOn(console, "log");
    let capturedLog = "";

    const captureLog = () => {
      capturedLog = log.mock.calls.map((args) => args.join(" ")).join("\n");
    };

    try {
      await runScanMode(parsedCli({ lines: [2] }), [
        "test/fixtures/sample.ts",
        "test/fixtures/unary.ts",
      ]);
    } finally {
      captureLog();

      log.mockRestore();
    }

    const text = capturedLog;

    const sample = await Effect.runPromise(scanFile("test/fixtures/sample.ts", [2]));

    const unary = await Effect.runPromise(scanFile("test/fixtures/unary.ts", [2]));

    expect(text).toContain("sample.ts");
    expect(text).toContain(`Found ${sample.length + unary.length} mutation sites across 2 files`);
  });

  test("main delegates to parsed argv handling", async () => {
    const run = spyOn(cliRun, "runMain");
    let code: number | undefined;

    try {
      await main(["bun", "mutate4ts", "--scan", "test/fixtures/sample.ts"], ((exitCode: number) => {
        code = exitCode;

        return undefined as never;
      }) as never);

      expect(run).toHaveBeenCalled();
      expect(code).toBe(0);
    } finally {
      run.mockRestore();
    }
  });

  test("runMain applies in-memory baseline renames", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m4t-rename-"));

    mkdirSync(join(dir, ".quality"), { recursive: true });

    await Bun.write(join(dir, "src.ts"), "export const x = !true;\n");

    await Bun.write(join(dir, "legacy.ts"), "export const y = 1;\n");

    await Bun.write(
      join(dir, ".quality/mutate4ts-baseline.json"),
      JSON.stringify({ version: 1, files: { "legacy.ts": 1 } }),
    );

    await Bun.write(join(dir, "renames.txt"), "legacy.ts\tsrc.ts\n");

    const cwd = process.cwd();

    process.chdir(dir);

    const apply = spyOn(baselineTransform, "applyRenamesInMemory");

    try {
      await runMain(
        parsedCli({
          scan: true,
          testCommand: ["true"],
          lines: undefined,
          verbose: false,
          timeoutFactor: 2,
          filesFlags: ["src.ts"],
          filesFrom: undefined,
          renamesFrom: "renames.txt",
          report: "human",
          baselinePath: ".quality/mutate4ts-baseline.json",
          updateBaseline: false,
          seed: false,
          legacySourceFile: undefined,
        }),
      );

      expect(apply).toHaveBeenCalled();
    } finally {
      apply.mockRestore();

      process.chdir(cwd);

      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("runFromArgv maps unexpected failures to json exit 2", async () => {
    const err = spyOn(console, "error");
    const errors = () => err.mock.calls.map((args) => args.join(" "));

    try {
      const code = await runFromArgv(
        ["bun", "mutate4ts", "--report", "json", "--files", "test/fixtures/sample.ts"],
        () => Promise.reject(new Error("boom")),
      );

      expect(code).toBe(2);
      expect(errors().join("\n")).toContain("boom");
      expect(errors().join("\n")).not.toContain("Usage:");
    } finally {
      err.mockRestore();
    }
  });

  test("runScanMode returns a failing code when scan fails", async () => {
    const err = spyOn(console, "error");
    const errors = () => err.mock.calls.map((args) => args.join(" "));

    try {
      const code = await runScanMode({ lines: undefined } as ParsedCli, ["nope.ts"]);

      expect(code).toBeGreaterThan(0);
      expect(errors().join("\n")).toContain("nope.ts");
    } finally {
      err.mockRestore();
    }
  });

  test("registerMutationInterrupt ignores duplicate SIGINT", async () => {
    const fiber = Effect.runFork(Effect.never);

    registerMutationInterrupt(fiber);

    process.emit("SIGINT");

    await Effect.runPromise(Fiber.await(fiber));

    const first = fiber.pollUnsafe();

    expect(first).toBeDefined();

    process.emit("SIGINT");

    expect(fiber.pollUnsafe()).toBe(first);
  });

  test("runScanMode handles empty target list", async () => {
    const log = spyOn(console, "log");
    let capturedLog = "";

    const captureLog = () => {
      capturedLog = log.mock.calls.map((args) => args.join(" ")).join("\n");
    };

    try {
      await runScanMode({ lines: undefined } as ParsedCli, []);
    } finally {
      captureLog();

      log.mockRestore();
    }

    expect(capturedLog).toContain("No mutation sites");
  });

  test("runScanMode names a file that has one site", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m4t-one-scan-"));
    const body = "export function ready(x: number): number {\n  return x;\n}\n";

    await Bun.write(join(dir, "a.ts"), body);

    await Bun.write(join(dir, "b.ts"), body);

    const log = spyOn(console, "log");
    let capturedLog = "";

    const captureLog = () => {
      capturedLog = log.mock.calls.map((args) => args.join(" ")).join("\n");
    };

    try {
      await runScanMode({ lines: undefined } as ParsedCli, [join(dir, "a.ts"), join(dir, "b.ts")]);
    } finally {
      captureLog();

      log.mockRestore();

      rmSync(dir, { recursive: true, force: true });
    }

    const text = capturedLog;

    expect(text).toContain("a.ts");
    expect(text).toContain("b.ts");
  });

  test("empty rename list does not rewrite the baseline", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m4t-empty-rename-"));

    mkdirSync(join(dir, ".quality"), { recursive: true });

    await Bun.write(join(dir, "src.ts"), "export const x = 1;\n");

    await Bun.write(
      join(dir, ".quality/mutate4ts-baseline.json"),
      JSON.stringify({ version: 1, files: { "src.ts": 1 } }),
    );

    await Bun.write(join(dir, "renames.txt"), "");

    const cwd = process.cwd();

    process.chdir(dir);

    const apply = spyOn(baselineTransform, "applyRenamesInMemory");

    try {
      await runMain(
        parsedCli({
          scan: true,
          filesFlags: ["src.ts"],
          renamesFrom: "renames.txt",
          baselinePath: ".quality/mutate4ts-baseline.json",
        }),
      );

      expect(apply).not.toHaveBeenCalled();
    } finally {
      apply.mockRestore();

      process.chdir(cwd);

      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("renames without a baseline file do not fail the scan", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m4t-norename-"));

    await Bun.write(join(dir, "src.ts"), "export const x = 1;\n");

    await Bun.write(join(dir, "renames.txt"), "old.ts\tsrc.ts\n");

    const cwd = process.cwd();

    process.chdir(dir);

    try {
      await runMain(
        parsedCli({
          scan: true,
          filesFlags: ["src.ts"],
          renamesFrom: "renames.txt",
          baselinePath: ".quality/missing-baseline.json",
        }),
      );
    } finally {
      process.chdir(cwd);

      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("scoped baseline update keeps keys outside the selection", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m4t-scoped-base-"));

    mkdirSync(join(dir, ".quality"), { recursive: true });

    await Bun.write(join(dir, "src.ts"), "export const ready = true;\n");

    const baselinePath = join(dir, ".quality/mutate4ts-baseline.json");

    await Bun.write(
      baselinePath,
      JSON.stringify({ version: 1, files: { "src.ts": 100, "gone.ts": 1 } }),
    );

    const cwd = process.cwd();

    process.chdir(dir);

    try {
      await runMain(
        parsedCli({
          updateBaseline: true,
          filesFlags: ["src.ts"],
          testCommand: ["true"],
          report: "human",
          baselinePath: ".quality/mutate4ts-baseline.json",
        }),
      );

      const doc = JSON.parse(await Bun.file(baselinePath).text()) as {
        files: Record<string, number>;
      };

      expect(doc.files["gone.ts"]).toBe(1);
    } finally {
      process.chdir(cwd);

      rmSync(dir, { recursive: true, force: true });
    }
  });
});
