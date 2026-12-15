import { test, expect, describe, spyOn, beforeEach, afterEach } from "bun:test";
import { parseCliOptions, parsedCli, validateCliContract, exitWithJsonError } from "./options.ts";
import { UsageError } from "../file-contract/paths/path-key.ts";

function argv(...args: string[]): string[] {
  return ["bun", "script.ts", ...args];
}

describe("parseCliOptions", () => {
  let exit: ReturnType<typeof spyOn>;

  beforeEach(() => {
    exit = spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`);
    }) as never);
  });

  afterEach(() => {
    exit.mockRestore();
  });

  test("parses positional sourceFile argument", () => {
    const opts = parseCliOptions(argv("src/index.ts"));
    expect(opts.legacySourceFile).toBe("src/index.ts");
  });

  test("parses --scan flag", () => {
    const opts = parseCliOptions(argv("--scan", "src/index.ts"));
    expect(opts.scan).toBe(true);
  });

  test("parses --test-command", () => {
    const opts = parseCliOptions(argv("--test-command", "npm test", "src/index.ts"));
    expect(opts.testCommand).toEqual(["npm", "test"]);
  });

  test("parses --lines into number array", () => {
    const opts = parseCliOptions(argv("--lines", "1,5,10", "src/index.ts"));
    expect(opts.lines).toEqual([1, 5, 10]);
    expect(opts.legacySourceFile).toBe("src/index.ts");
  });

  test("a --lines value is not a source file", () => {
    const opts = parseCliOptions(argv("--lines", "1,5"));
    expect(opts.lines).toEqual([1, 5]);
    expect(opts.legacySourceFile).toBeUndefined();
  });

  test("parses --timeout-factor", () => {
    const opts = parseCliOptions(argv("--timeout-factor", "3", "src/index.ts"));
    expect(opts.timeoutFactor).toBe(3);
    expect(opts.legacySourceFile).toBe("src/index.ts");
  });

  test("a numeric flag value is not a source file", () => {
    const opts = parseCliOptions(argv("--timeout-factor", "3"));
    expect(opts.timeoutFactor).toBe(3);
    expect(opts.legacySourceFile).toBeUndefined();
  });

  test("parses --verbose flag", () => {
    const opts = parseCliOptions(argv("--verbose", "src/index.ts"));
    expect(opts.verbose).toBe(true);
  });

  test("applies defaults", () => {
    const opts = parseCliOptions(argv("src/index.ts"));
    expect(opts.scan).toBe(false);
    expect(opts.testCommand).toEqual(["bun", "test"]);
    expect(opts.lines).toBeUndefined();
    expect(opts.timeoutFactor).toBe(2);
    expect(opts.verbose).toBe(false);
    expect(opts.filesFlags).toEqual([]);
    expect(opts.filesFrom).toBeUndefined();
    expect(opts.renamesFrom).toBeUndefined();
    expect(opts.report).toBe("human");
    expect(opts.baselinePath).toBe(".quality/mutate4ts-baseline.json");
    expect(opts.updateBaseline).toBe(false);
    expect(opts.seed).toBe(false);
    const defaults = parsedCli();
    expect(defaults.scan).toBe(false);
    expect(defaults.verbose).toBe(false);
    expect(defaults.updateBaseline).toBe(false);
    expect(defaults.seed).toBe(false);
    expect(defaults.report).toBe("human");
    expect(defaults.timeoutFactor).toBe(2);
    expect(defaults.testCommand).toEqual(["bun", "test"]);
  });

  test("parses file-list and baseline flags", () => {
    const opts = parseCliOptions(
      argv(
        "--files",
        "a.ts",
        "--files=b.ts",
        "--files-from",
        "list.txt",
        "--renames-from",
        "renames.txt",
        "--report",
        "json",
        "--baseline",
        ".quality/x.json",
        "--update-baseline",
        "--seed",
      ),
    );
    expect(opts.filesFlags).toEqual(["a.ts", "b.ts"]);
    expect(opts.filesFrom).toBe("list.txt");
    expect(opts.renamesFrom).toBe("renames.txt");
    expect(opts.report).toBe("json");
    expect(opts.baselinePath).toBe(".quality/x.json");
    expect(opts.updateBaseline).toBe(true);
    expect(opts.seed).toBe(true);
    expect(opts.legacySourceFile).toBeUndefined();
  });
});

describe("validateCliContract", () => {
  test("rejects incompatible seed flags", () => {
    expect(() => validateCliContract(parsedCli({ seed: true }))).not.toThrow();
    expect(() => validateCliContract(parsedCli({ seed: true, updateBaseline: true }))).toThrow(
      UsageError,
    );
    expect(() => validateCliContract(parsedCli({ seed: true, filesFlags: ["a.ts"] }))).toThrow(
      UsageError,
    );
    expect(() => validateCliContract(parsedCli({ seed: true, filesFrom: "list.txt" }))).toThrow(
      UsageError,
    );
    expect(() =>
      validateCliContract(parsedCli({ seed: true, legacySourceFile: "src/a.ts" })),
    ).toThrow(UsageError);
  });

  test("rejects --scan with --report json", () => {
    expect(() => validateCliContract(parsedCli({ scan: true, report: "json" }))).toThrow(
      UsageError,
    );
    expect(() => validateCliContract(parsedCli({ scan: true, report: "human" }))).not.toThrow();
    expect(() => validateCliContract(parsedCli({ scan: false, report: "json" }))).not.toThrow();
  });

  test("rejects stdin for both path lists", () => {
    expect(() => validateCliContract(parsedCli({ filesFrom: "-", renamesFrom: "-" }))).toThrow(
      UsageError,
    );
    expect(() =>
      validateCliContract(parsedCli({ filesFrom: "-", renamesFrom: "renames.txt" })),
    ).not.toThrow();
    expect(() =>
      validateCliContract(parsedCli({ filesFrom: "files.txt", renamesFrom: "-" })),
    ).not.toThrow();
  });
});

describe("exit paths", () => {
  class ExitSignal extends Error {
    constructor(readonly code: number | undefined) {
      super(`exit ${code}`);
    }
  }

  function captureExit(run: () => unknown): { code: number | undefined; out: string; err: string } {
    const logs: string[] = [];
    const errors: string[] = [];
    const exit = spyOn(process, "exit").mockImplementation(((code?: number) => {
      throw new ExitSignal(code);
    }) as never);
    const log = spyOn(console, "log").mockImplementation(
      (...a: unknown[]) => void logs.push(a.join(" ")),
    );
    const error = spyOn(console, "error").mockImplementation(
      (...a: unknown[]) => void errors.push(a.join(" ")),
    );
    try {
      run();
      throw new Error("expected process.exit to be called");
    } catch (e) {
      if (!(e instanceof ExitSignal)) throw e;
      return { code: e.code, out: logs.join("\n"), err: errors.join("\n") };
    } finally {
      exit.mockRestore();
      log.mockRestore();
      error.mockRestore();
    }
  }

  test("--help prints usage and exits 0", () => {
    const { code, out } = captureExit(() => parseCliOptions(argv("--help")));
    expect(code).toBe(0);
    expect(out).toStartWith("Usage: mutate4ts [options] [sourceFile]");
  });

  test("invalid --lines value prints error and usage to stderr, exits 2", () => {
    const { code, err } = captureExit(() =>
      parseCliOptions(argv("--lines", "1,x", "src/index.ts")),
    );
    expect(code).toBe(2);
    expect(err).toContain("Error: Invalid --lines value: 1,x");
    expect(err).toContain("Usage: mutate4ts");
  });

  test("unknown flag exits 2", () => {
    const { code, err } = captureExit(() => parseCliOptions(argv("--nope")));
    expect(code).toBe(2);
    expect(err).toContain("Unknown flag: --nope");
  });

  test("exitWithJsonError exits 2", () => {
    const { code, err } = captureExit(() => exitWithJsonError("bad json mode"));
    expect(code).toBe(2);
    expect(err).toContain("bad json mode");
  });

  test("--files without value exits 2", () => {
    const { code, err } = captureExit(() => parseCliOptions(argv("--files")));
    expect(code).toBe(2);
    expect(err).toContain("--files requires a path");
  });

  test("unknown --report value exits 2", () => {
    const { code, err } = captureExit(() => parseCliOptions(argv("--report", "xml")));
    expect(code).toBe(2);
    expect(err).toContain("Unknown --report value");
  });

  test("missing string flag values exit 2", () => {
    for (const flag of [
      "--test-command",
      "--files-from",
      "--renames-from",
      "--baseline",
      "--report",
    ]) {
      const { code, err } = captureExit(() => parseCliOptions(argv(flag)));
      expect(code).toBe(2);
      expect(err).toContain("Missing value");
    }
  });

  test("missing --lines value exits 2", () => {
    const { code, err } = captureExit(() => parseCliOptions(argv("--lines")));
    expect(code).toBe(2);
    expect(err).toContain("Missing value for --lines");
  });

  test("invalid --timeout-factor exits 2", () => {
    const { code, err } = captureExit(() =>
      parseCliOptions(argv("--timeout-factor", "abc", "a.ts")),
    );
    expect(code).toBe(2);
    expect(err).toContain("Invalid number for --timeoutFactor: abc");
  });

  test("parses a positive integer --concurrency", () => {
    const opts = parseCliOptions(argv("--concurrency", "4", "a.ts"));
    expect(opts.concurrency).toBe(4);
  });

  test("a missing --concurrency value exits 2", () => {
    const { code, err } = captureExit(() => parseCliOptions(argv("--concurrency")));
    expect(code).toBe(2);
    expect(err).toContain("Invalid number for --concurrency");
  });

  test("a zero --concurrency value exits 2", () => {
    const { code, err } = captureExit(() => parseCliOptions(argv("--concurrency", "0")));
    expect(code).toBe(2);
    expect(err).toContain("Invalid number for --concurrency");
  });

  test("a fractional --concurrency value exits 2", () => {
    const { code, err } = captureExit(() => parseCliOptions(argv("--concurrency", "1.5")));
    expect(code).toBe(2);
    expect(err).toContain("Invalid number for --concurrency");
  });

  test("a non-numeric --concurrency value exits 2", () => {
    const { code, err } = captureExit(() => parseCliOptions(argv("--concurrency", "abc")));
    expect(code).toBe(2);
    expect(err).toContain("Invalid number for --concurrency");
  });
});
