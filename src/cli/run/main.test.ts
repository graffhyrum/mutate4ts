import { describe, test, expect, spyOn } from "bun:test";
import { mkdtempSync, writeFileSync, mkdirSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect, Fiber } from "effect";
import { FileError } from "../../engine/io/file-ops.ts";
import * as baselineDoc from "../../file-contract/baseline/document.ts";
import * as cliRun from "./run.ts";
import { main, registerMutationInterrupt, runFromArgv, runMain, runScanMode } from "./run.ts";
import { parsedCli, type ParsedCli } from "../options.ts";
import { scanFile } from "../../engine/run/scan.ts";

describe("cli-run entrypoints", () => {
  test("runScanMode prints sites for one file", async () => {
    const logs: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => void logs.push(args.join(" "));
    try {
      await runScanMode({ lines: undefined } as ParsedCli, ["test/fixtures/sample.ts"]);
    } finally {
      console.log = log;
    }
    expect(logs.join("\n")).toContain("mutation sites");
    expect(logs.join("\n")).not.toContain("across");
  });

  test("runFromArgv requires baseline for update", async () => {
    let code: number | undefined;
    const exit = spyOn(process, "exit").mockImplementation(((c?: number) => {
      code = c;
      throw new Error("exit");
    }) as never);
    const error = spyOn(console, "error").mockImplementation(() => {});
    await expect(
      runFromArgv([
        "bun",
        "mutate4ts",
        "--update-baseline",
        "--report",
        "json",
        "--baseline",
        ".quality/does-not-exist-baseline.json",
      ]),
    ).rejects.toThrow("exit");
    expect(code).toBe(2);
    exit.mockRestore();
    error.mockRestore();
  });

  test("runFromArgv rejects invalid seed usage", async () => {
    let code: number | undefined;
    const exit = spyOn(process, "exit").mockImplementation(((c?: number) => {
      code = c;
      throw new Error("exit");
    }) as never);
    const errors: string[] = [];
    const error = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.join(" "));
    });
    await expect(runFromArgv(["bun", "mutate4ts", "--seed", "--files", "a.ts"])).rejects.toThrow(
      "exit",
    );
    expect(code).toBe(2);
    expect(errors.join("\n")).toContain("--seed");
    expect(errors.join("\n")).toContain("Usage:");
    exit.mockRestore();
    error.mockRestore();
  });

  test("runMain scan mode resolves scoped targets", async () => {
    const logs: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => void logs.push(args.join(" "));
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
      console.log = log;
    }
    expect(logs.join("\n")).toContain("mutation sites");
  });

  test("runMain completes scoped json mutation run", async () => {
    let code: number | undefined;
    const exit = spyOn(process, "exit").mockImplementation(((c?: number) => {
      code = c;
      throw new Error("exit");
    }) as never);
    const err = spyOn(console, "error").mockImplementation(() => {});
    try {
      await expect(
        runMain(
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
        ),
      ).rejects.toThrow("exit");
      expect(code).toBe(1);
    } finally {
      exit.mockRestore();
      err.mockRestore();
    }
  });

  test("runMain exits when mutation pipeline fails", async () => {
    let code: number | undefined;
    const exit = spyOn(process, "exit").mockImplementation(((c?: number) => {
      code = c;
      throw new Error("exit");
    }) as never);
    const errors: string[] = [];
    const err = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.join(" "));
    });
    const fail = spyOn(cliRun, "buildMultiFileProgram").mockReturnValue(
      Effect.fail(new FileError({ path: "x.ts", cause: new Error("boom") })),
    );
    try {
      await expect(
        runMain(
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
        ),
      ).rejects.toThrow("exit");
      expect(code).toBeGreaterThan(0);
      expect(errors.join("\n")).toContain("x.ts");
    } finally {
      fail.mockRestore();
      exit.mockRestore();
      err.mockRestore();
    }
  });

  test("runScanMode lists multiple fixture files", async () => {
    const logs: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => void logs.push(args.join(" "));
    try {
      await runScanMode(parsedCli({ lines: [2] }), [
        "test/fixtures/sample.ts",
        "test/fixtures/unary.ts",
      ]);
    } finally {
      console.log = log;
    }
    const text = logs.join("\n");
    const sample = await Effect.runPromise(scanFile("test/fixtures/sample.ts", [2]));
    const unary = await Effect.runPromise(scanFile("test/fixtures/unary.ts", [2]));
    expect(text).toContain("sample.ts");
    expect(text).toContain(`Found ${sample.length + unary.length} mutation sites across 2 files`);
  });

  test("main delegates to parsed argv handling", async () => {
    const run = spyOn(cliRun, "runMain").mockResolvedValue(undefined);
    await main();
    expect(run).toHaveBeenCalled();
    run.mockRestore();
  });

  test("runMain applies in-memory baseline renames", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m4t-rename-"));
    mkdirSync(join(dir, ".quality"), { recursive: true });
    writeFileSync(join(dir, "src.ts"), "export const x = !true;\n");
    writeFileSync(join(dir, "legacy.ts"), "export const y = 1;\n");
    writeFileSync(
      join(dir, ".quality/mutate4ts-baseline.json"),
      JSON.stringify({ version: 1, files: { "legacy.ts": 1 } }),
    );
    writeFileSync(join(dir, "renames.txt"), "legacy.ts\tsrc.ts\n");
    const cwd = process.cwd();
    process.chdir(dir);
    const apply = spyOn(baselineDoc, "applyRenamesInMemory");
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
    let code: number | undefined;
    const exit = spyOn(process, "exit").mockImplementation(((c?: number) => {
      code = c;
      throw new Error("exit");
    }) as never);
    const errors: string[] = [];
    const err = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.join(" "));
    });
    const broken = spyOn(cliRun, "runMain").mockRejectedValueOnce(new Error("boom"));
    try {
      await expect(
        runFromArgv(["bun", "mutate4ts", "--report", "json", "--files", "test/fixtures/sample.ts"]),
      ).rejects.toThrow("exit");
      expect(code).toBe(2);
      expect(errors.join("\n")).toContain("boom");
      expect(errors.join("\n")).not.toContain("Usage:");
    } finally {
      broken.mockRestore();
      exit.mockRestore();
      err.mockRestore();
    }
  });

  test("runScanMode exits when scan fails", async () => {
    let code: number | undefined;
    const exit = spyOn(process, "exit").mockImplementation(((c?: number) => {
      code = c;
      throw new Error("exit");
    }) as never);
    const errors: string[] = [];
    const err = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      errors.push(args.join(" "));
    });
    try {
      await expect(runScanMode({ lines: undefined } as ParsedCli, ["nope.ts"])).rejects.toThrow(
        "exit",
      );
      expect(code).toBeGreaterThan(0);
      expect(errors.join("\n")).toContain("nope.ts");
    } finally {
      exit.mockRestore();
      err.mockRestore();
    }
  });

  test("registerMutationInterrupt ignores duplicate SIGINT", async () => {
    const fiber = Effect.runFork(Effect.never);
    registerMutationInterrupt(fiber);
    process.emit("SIGINT");
    await Bun.sleep(20);
    const first = fiber.unsafePoll();
    expect(first).not.toBeNull();
    process.emit("SIGINT");
    await Bun.sleep(20);
    expect(fiber.unsafePoll()).toBe(first);
  });

  test("runScanMode handles empty target list", async () => {
    const logs: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => void logs.push(args.join(" "));
    try {
      await runScanMode({ lines: undefined } as ParsedCli, []);
    } finally {
      console.log = log;
    }
    expect(logs.join("\n")).toContain("No mutation sites");
  });

  test("runScanMode names a file that has one site", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m4t-one-scan-"));
    const body = "export function ready(x: number): number {\n  return x;\n}\n";
    writeFileSync(join(dir, "a.ts"), body);
    writeFileSync(join(dir, "b.ts"), body);
    const logs: string[] = [];
    const log = console.log;
    console.log = (...args: unknown[]) => void logs.push(args.join(" "));
    try {
      await runScanMode({ lines: undefined } as ParsedCli, [join(dir, "a.ts"), join(dir, "b.ts")]);
    } finally {
      console.log = log;
      rmSync(dir, { recursive: true, force: true });
    }
    const text = logs.join("\n");
    expect(text).toContain("a.ts");
    expect(text).toContain("b.ts");
  });

  test("empty rename list does not rewrite the baseline", async () => {
    const dir = mkdtempSync(join(tmpdir(), "m4t-empty-rename-"));
    mkdirSync(join(dir, ".quality"), { recursive: true });
    writeFileSync(join(dir, "src.ts"), "export const x = 1;\n");
    writeFileSync(
      join(dir, ".quality/mutate4ts-baseline.json"),
      JSON.stringify({ version: 1, files: { "src.ts": 1 } }),
    );
    writeFileSync(join(dir, "renames.txt"), "");
    const cwd = process.cwd();
    process.chdir(dir);
    const apply = spyOn(baselineDoc, "applyRenamesInMemory");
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
    writeFileSync(join(dir, "src.ts"), "export const x = 1;\n");
    writeFileSync(join(dir, "renames.txt"), "old.ts\tsrc.ts\n");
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
    writeFileSync(join(dir, "src.ts"), "export const ready = true;\n");
    const baselinePath = join(dir, ".quality/mutate4ts-baseline.json");
    writeFileSync(
      baselinePath,
      JSON.stringify({ version: 1, files: { "src.ts": 100, "gone.ts": 1 } }),
    );
    const cwd = process.cwd();
    process.chdir(dir);
    const exit = spyOn(process, "exit").mockImplementation(((c?: number) => {
      throw new Error(`exit ${c}`);
    }) as never);
    try {
      await expect(
        runMain(
          parsedCli({
            updateBaseline: true,
            filesFlags: ["src.ts"],
            testCommand: ["true"],
            report: "human",
            baselinePath: ".quality/mutate4ts-baseline.json",
          }),
        ),
      ).rejects.toThrow("exit");
      const doc = JSON.parse(readFileSync(baselinePath, "utf8")) as {
        files: Record<string, number>;
      };
      expect(doc.files["gone.ts"]).toBe(1);
    } finally {
      exit.mockRestore();
      process.chdir(cwd);
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
