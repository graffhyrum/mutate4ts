import { availableParallelism } from "node:os";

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

  get scan() {
    return this.#scan;
  }
  get testCommand() {
    return this.#testCommand;
  }
  get lines() {
    return this.#lines;
  }
  get verbose() {
    return this.#verbose;
  }
  get timeoutFactor() {
    return this.#timeoutFactor;
  }
  get filesFlags() {
    return this.#filesFlags;
  }
  get filesFrom() {
    return this.#filesFrom;
  }
  get renamesFrom() {
    return this.#renamesFrom;
  }
  get report() {
    return this.#report;
  }
  get baselinePath() {
    return this.#baselinePath;
  }
  get updateBaseline() {
    return this.#updateBaseline;
  }
  get seed() {
    return this.#seed;
  }
  get legacySourceFile() {
    return this.#legacySourceFile;
  }
  get concurrency() {
    return this.#concurrency;
  }
  get noCache() {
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

export function parsedCli(overrides: Partial<ParsedInit> = {}) {
  return new ParsedCli({ ...PARSED_DEFAULTS, ...overrides });
}
