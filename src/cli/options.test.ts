import { availableParallelism } from "node:os";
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

  test("scan is off by default", () => {
    expect(parseCliOptions(argv("src/index.ts")).scan).toBe(false);
  });

  test("the default test command is bun test", () => {
    expect(parseCliOptions(argv("src/index.ts")).testCommand).toEqual(["bun", "test"]);
  });

  test("lines are absent by default", () => {
    expect(parseCliOptions(argv("src/index.ts")).lines).toBeUndefined();
  });

  test("the default timeout factor is 2", () => {
    expect(parseCliOptions(argv("src/index.ts")).timeoutFactor).toBe(2);
  });

  test("verbose is off by default", () => {
    expect(parseCliOptions(argv("src/index.ts")).verbose).toBe(false);
  });

  test("the file list is empty by default", () => {
    expect(parseCliOptions(argv("src/index.ts")).filesFlags).toEqual([]);
  });

  test("files-from is absent by default", () => {
    expect(parseCliOptions(argv("src/index.ts")).filesFrom).toBeUndefined();
  });

  test("renames-from is absent by default", () => {
    expect(parseCliOptions(argv("src/index.ts")).renamesFrom).toBeUndefined();
  });

  test("the default report mode is human", () => {
    expect(parseCliOptions(argv("src/index.ts")).report).toBe("human");
  });

  test("the default baseline path is in .quality", () => {
    expect(parseCliOptions(argv("src/index.ts")).baselinePath).toBe(
      ".quality/mutate4ts-baseline.json",
    );
  });

  test("baseline updates are off by default", () => {
    expect(parseCliOptions(argv("src/index.ts")).updateBaseline).toBe(false);
  });

  test("seeding is off by default", () => {
    expect(parseCliOptions(argv("src/index.ts")).seed).toBe(false);
  });

  test("parsedCli supplies the caller defaults", () => {
    const defaults = parsedCli();
    expect(defaults).toMatchObject({
      scan: false,
      verbose: false,
      updateBaseline: false,
      seed: false,
      report: "human",
      timeoutFactor: 2,
      testCommand: ["bun", "test"],
      concurrency: availableParallelism(),
      noCache: false,
    });
  });

  test("repeated --files flags accumulate", () => {
    expect(parseCliOptions(argv("--files", "a.ts", "--files=b.ts")).filesFlags).toEqual([
      "a.ts",
      "b.ts",
    ]);
  });

  test("parses --files-from", () => {
    expect(parseCliOptions(argv("--files-from", "list.txt")).filesFrom).toBe("list.txt");
  });

  test("parses --renames-from", () => {
    expect(parseCliOptions(argv("--renames-from", "renames.txt")).renamesFrom).toBe("renames.txt");
  });

  test("parses --report json", () => {
    expect(parseCliOptions(argv("--report", "json")).report).toBe("json");
  });

  test("parses --baseline", () => {
    expect(parseCliOptions(argv("--baseline", ".quality/x.json")).baselinePath).toBe(
      ".quality/x.json",
    );
  });

  test("parses --update-baseline", () => {
    expect(parseCliOptions(argv("--update-baseline")).updateBaseline).toBe(true);
  });

  test("parses --seed", () => {
    expect(parseCliOptions(argv("--seed")).seed).toBe(true);
  });
});

describe("validateCliContract", () => {
  test("a seed-only run is allowed", () => {
    expect(() => validateCliContract(parsedCli({ seed: true }))).not.toThrow();
  });

  test("seed rejects --update-baseline", () => {
    expect(() => validateCliContract(parsedCli({ seed: true, updateBaseline: true }))).toThrow(
      UsageError,
    );
  });

  test("seed rejects a file flag", () => {
    expect(() => validateCliContract(parsedCli({ seed: true, filesFlags: ["a.ts"] }))).toThrow(
      UsageError,
    );
  });

  test("seed rejects --files-from", () => {
    expect(() => validateCliContract(parsedCli({ seed: true, filesFrom: "list.txt" }))).toThrow(
      UsageError,
    );
  });

  test("seed rejects a legacy source file", () => {
    expect(() =>
      validateCliContract(parsedCli({ seed: true, legacySourceFile: "src/a.ts" })),
    ).toThrow(UsageError);
  });

  test("scan rejects a json report", () => {
    expect(() => validateCliContract(parsedCli({ scan: true, report: "json" }))).toThrow(
      UsageError,
    );
  });

  test("scan allows a human report", () => {
    expect(() => validateCliContract(parsedCli({ scan: true, report: "human" }))).not.toThrow();
  });

  test("a json report without scan is allowed", () => {
    expect(() => validateCliContract(parsedCli({ scan: false, report: "json" }))).not.toThrow();
  });

  test("both path lists cannot read stdin", () => {
    expect(() => validateCliContract(parsedCli({ filesFrom: "-", renamesFrom: "-" }))).toThrow(
      UsageError,
    );
  });

  test("only files-from reading stdin is allowed", () => {
    expect(() =>
      validateCliContract(parsedCli({ filesFrom: "-", renamesFrom: "renames.txt" })),
    ).not.toThrow();
  });

  test("only renames-from reading stdin is allowed", () => {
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

  test.each(["--test-command", "--files-from", "--renames-from", "--baseline", "--report"])(
    "missing %s value exits 2",
    (flag) => {
      const { code, err } = captureExit(() => parseCliOptions(argv(flag)));
      expect(code).toBe(2);
      expect(err).toContain("Missing value");
    },
  );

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
