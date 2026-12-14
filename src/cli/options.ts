import { availableParallelism } from "node:os";
import { normalizeBaselineKey, UsageError } from "../file-contract/paths/path-key.ts";

export type ReportMode = "human" | "json";

type ParsedInit = {
  readonly scan: boolean;
  readonly testCommand: readonly string[];
  readonly lines: readonly number[] | undefined;
  readonly verbose: boolean;
  readonly timeoutFactor: number;
  readonly filesFlags: string[];
  readonly filesFrom: string | undefined;
  readonly renamesFrom: string | undefined;
  readonly report: ReportMode;
  readonly baselinePath: string;
  readonly updateBaseline: boolean;
  readonly seed: boolean;
  readonly legacySourceFile: string | undefined;
  readonly concurrency: number;
  readonly noCache: boolean;
};

export class ParsedCli {
  readonly #scan: boolean;
  readonly #testCommand: readonly string[];
  readonly #lines: readonly number[] | undefined;
  readonly #verbose: boolean;
  readonly #timeoutFactor: number;
  readonly #filesFlags: string[];
  readonly #filesFrom: string | undefined;
  readonly #renamesFrom: string | undefined;
  readonly #report: ReportMode;
  readonly #baselinePath: string;
  readonly #updateBaseline: boolean;
  readonly #seed: boolean;
  readonly #legacySourceFile: string | undefined;
  readonly #concurrency: number;
  readonly #noCache: boolean;

  constructor(init: ParsedInit) {
    this.#scan = init.scan;
    this.#testCommand = init.testCommand;
    this.#lines = init.lines;
    this.#verbose = init.verbose;
    this.#timeoutFactor = init.timeoutFactor;
    this.#filesFlags = init.filesFlags;
    this.#filesFrom = init.filesFrom;
    this.#renamesFrom = init.renamesFrom;
    this.#report = init.report;
    this.#baselinePath = init.baselinePath;
    this.#updateBaseline = init.updateBaseline;
    this.#seed = init.seed;
    this.#legacySourceFile = init.legacySourceFile;
    this.#concurrency = init.concurrency;
    this.#noCache = init.noCache;
  }

  get scan(): boolean {
    return this.#scan;
  }
  get testCommand(): readonly string[] {
    return this.#testCommand;
  }
  get lines(): readonly number[] | undefined {
    return this.#lines;
  }
  get verbose(): boolean {
    return this.#verbose;
  }
  get timeoutFactor(): number {
    return this.#timeoutFactor;
  }
  get filesFlags(): string[] {
    return this.#filesFlags;
  }
  get filesFrom(): string | undefined {
    return this.#filesFrom;
  }
  get renamesFrom(): string | undefined {
    return this.#renamesFrom;
  }
  get report(): ReportMode {
    return this.#report;
  }
  get baselinePath(): string {
    return this.#baselinePath;
  }
  get updateBaseline(): boolean {
    return this.#updateBaseline;
  }
  get seed(): boolean {
    return this.#seed;
  }
  get legacySourceFile(): string | undefined {
    return this.#legacySourceFile;
  }
  get concurrency(): number {
    return this.#concurrency;
  }
  get noCache(): boolean {
    return this.#noCache;
  }
}

const PARSED_DEFAULTS: ParsedInit = {
  scan: false,
  testCommand: ["bun", "test"],
  lines: undefined,
  verbose: false,
  timeoutFactor: 2,
  filesFlags: [],
  filesFrom: undefined,
  renamesFrom: undefined,
  report: "human",
  baselinePath: ".quality/mutate4ts-baseline.json",
  updateBaseline: false,
  seed: false,
  legacySourceFile: undefined,
  concurrency: availableParallelism(),
  noCache: false,
};

export function parsedCli(overrides: Partial<ParsedInit> = {}): ParsedCli {
  return new ParsedCli({ ...PARSED_DEFAULTS, ...overrides });
}

function parseCliOptions(argv: readonly string[]): ParsedCli {
  const raw = preprocessArgv(argv.slice(2));
  return resolveParsed(raw);
}

type RawCli = {
  scan?: boolean;
  testCommand?: string;
  lines?: number[];
  verbose?: boolean;
  timeoutFactor?: number;
  files?: string[];
  filesFrom?: string;
  renamesFrom?: string;
  report?: string;
  baseline?: string;
  updateBaseline?: boolean;
  seed?: boolean;
  sourceFile?: string;
  concurrency?: number;
  noCache?: boolean;
};

function resolveParsed(raw: RawCli): ParsedCli {
  if (raw.report !== undefined && raw.report !== "json") {
    exitWithUsage(`Unknown --report value: ${raw.report}`);
  }
  return new ParsedCli({
    scan: raw.scan ?? false,
    testCommand: (raw.testCommand ?? "bun test").split(" "),
    lines: raw.lines,
    verbose: raw.verbose ?? false,
    timeoutFactor: raw.timeoutFactor ?? 2,
    filesFlags: (raw.files ?? []).map((p) => normalizeBaselineKey(p)),
    filesFrom: raw.filesFrom,
    renamesFrom: raw.renamesFrom,
    report: raw.report === "json" ? "json" : "human",
    baselinePath: raw.baseline ?? ".quality/mutate4ts-baseline.json",
    updateBaseline: raw.updateBaseline ?? false,
    seed: raw.seed ?? false,
    legacySourceFile: raw.sourceFile,
    concurrency: raw.concurrency ?? availableParallelism(),
    noCache: raw.noCache ?? false,
  });
}

function preprocessArgv(args: readonly string[]): RawCli {
  const result: RawCli = {};
  let i = 0;
  while (i < args.length) {
    i = processArg(args, i, result);
  }
  return result;
}

function processArg(args: readonly string[], i: number, result: RawCli): number {
  const arg = args[i] ?? "";
  if (arg === "--scan") return setBool(result, "scan", i);
  if (arg === "--verbose") return setBool(result, "verbose", i);
  if (arg === "--update-baseline") return setBool(result, "updateBaseline", i);
  if (arg === "--seed") return setBool(result, "seed", i);
  if (arg === "--no-cache") return setBool(result, "noCache", i);
  if (arg === "--test-command") return setString(args, result, "testCommand", i);
  if (arg === "--lines") return setLines(args, result, i);
  if (arg === "--timeout-factor") return setNumber(args, result, "timeoutFactor", i);
  if (arg === "--concurrency") return setConcurrency(args, result, i);
  if (arg === "--files-from") return setString(args, result, "filesFrom", i);
  if (arg === "--renames-from") return setString(args, result, "renamesFrom", i);
  if (arg === "--baseline") return setString(args, result, "baseline", i);
  if (arg === "--report") return setString(args, result, "report", i);
  if (arg.startsWith("--files=")) {
    pushFile(result, arg.slice("--files=".length));
    return i + 1;
  }
  if (arg === "--files") {
    const next = args[i + 1];
    if (next === undefined || next.startsWith("-")) exitWithUsage("--files requires a path");
    pushFile(result, next);
    return i + 2;
  }
  if (arg === "--help") return showHelp();
  if (arg.startsWith("-")) return exitWithUsage(`Unknown flag: ${arg}`);
  result.sourceFile = arg;
  return i + 1;
}

function pushFile(result: RawCli, path: string): void {
  if (!result.files) result.files = [];
  result.files.push(path);
}

function setBool(result: RawCli, key: keyof RawCli, i: number): number {
  (result as Record<string, unknown>)[key] = true;
  return i + 1;
}

function setString(args: readonly string[], result: RawCli, key: keyof RawCli, i: number): number {
  const val = args[i + 1];
  if (val === undefined) return exitWithUsage(`Missing value for --${String(key)}`);
  (result as Record<string, unknown>)[key] = val;
  return i + 2;
}

function setNumber(args: readonly string[], result: RawCli, key: keyof RawCli, i: number): number {
  const val = Number(args[i + 1]);
  if (Number.isNaN(val))
    return exitWithUsage(`Invalid number for --${String(key)}: ${args[i + 1]}`);
  (result as Record<string, unknown>)[key] = val;
  return i + 2;
}

function setConcurrency(args: readonly string[], result: RawCli, i: number): number {
  const raw = args[i + 1];
  const val = Number(raw);
  if (raw === undefined || !Number.isInteger(val) || val < 1) {
    return exitWithUsage(`Invalid number for --concurrency: ${raw}`);
  }
  result.concurrency = val;
  return i + 2;
}

function setLines(args: readonly string[], result: RawCli, i: number): number {
  const value = args[i + 1];
  if (value === undefined) return exitWithUsage("Missing value for --lines");
  const nums = value.split(",").map(Number);
  if (nums.some(Number.isNaN)) return exitWithUsage(`Invalid --lines value: ${value}`);
  result.lines = nums;
  return i + 2;
}

function showHelp(): never {
  console.log(USAGE);
  return process.exit(0);
}

function exitWithUsage(message: string): never {
  console.error(`Error: ${message}\n`);
  console.error(USAGE);
  return process.exit(2);
}

export function exitWithJsonError(message: string): never {
  console.error(`Error: ${message}`);
  return process.exit(2);
}

export function validateCliContract(opts: ParsedCli): void {
  if (opts.seed) {
    if (opts.updateBaseline)
      throw new UsageError("--seed cannot be combined with --update-baseline");
    if (opts.filesFlags.length > 0 || opts.filesFrom !== undefined || opts.legacySourceFile) {
      throw new UsageError("--seed requires a full scan with no file list");
    }
  }
  if (opts.scan && opts.report === "json") {
    throw new UsageError("--scan does not support --report json");
  }
  if (opts.filesFrom === "-" && opts.renamesFrom === "-") {
    throw new UsageError("--files-from and --renames-from cannot both read stdin");
  }
}

const USAGE = `Usage: mutate4ts [options] [sourceFile]

Options:
  --files <path>        Target file (repeatable)
  --files-from <path>   Read target paths from file or - for stdin
  --renames-from <path> Baseline rename pairs (from<TAB>to per line)
  --report json         Emit machine-readable quality report on stdout
  --baseline <path>     Baseline file (default: .quality/mutate4ts-baseline.json)
  --update-baseline     Shrink stored counts after a passing run
  --seed                Create baseline from current violations (full scan only)
  --scan                List mutation sites without running tests
  --test-command CMD    Test command to run (default: "bun test")
  --lines N,N,...       Restrict mutations to specific lines
  --timeout-factor N    Timeout multiplier for test runs (default: 2)
  --concurrency N       Parallel mutant workers (default: CPU count)
  --no-cache            Ignore saved mutant results and run every mutant
  --verbose             Show detailed output
  --help                Show this help message`;

export { parseCliOptions, exitWithUsage, UsageError };
