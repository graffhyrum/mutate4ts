import { isAbsolute, join, relative } from "node:path";

export class CoverageSnapshot {
  readonly #lines: Record<string, Record<string, readonly string[]>>;
  readonly #durations: Record<string, number>;

  constructor(
    lines: Record<string, Record<string, readonly string[]>>,
    durations: Record<string, number>,
  ) {
    this.#lines = lines;
    this.#durations = durations;
  }

  lines(): Record<string, Record<string, readonly string[]>> {
    return this.#lines;
  }

  durations(): Record<string, number> {
    return this.#durations;
  }
}

export class CoverageIndex {
  readonly #root: string;
  readonly #lines: ReadonlyMap<string, ReadonlyMap<number, readonly string[]>>;
  readonly #durations: ReadonlyMap<string, number>;

  constructor(
    root: string,
    lines: ReadonlyMap<string, ReadonlyMap<number, readonly string[]>>,
    durations: ReadonlyMap<string, number>,
  ) {
    this.#root = root;
    this.#lines = lines;
    this.#durations = durations;
  }

  snapshot(): CoverageSnapshot {
    const lines: Record<string, Record<string, readonly string[]>> = {};
    for (const [file, byLine] of this.#lines) {
      const entries: Record<string, readonly string[]> = {};
      for (const [line, tests] of byLine) entries[String(line)] = tests;
      lines[file] = entries;
    }
    return new CoverageSnapshot(lines, Object.fromEntries(this.#durations));
  }

  static fromSnapshot(root: string, data: CoverageSnapshot): CoverageIndex {
    const lines = new Map<string, Map<number, readonly string[]>>();
    for (const [file, byLine] of Object.entries(data.lines())) {
      const entries = new Map<number, readonly string[]>();
      for (const [line, tests] of Object.entries(byLine)) entries.set(Number(line), tests);
      lines.set(file, entries);
    }
    return new CoverageIndex(root, lines, new Map(Object.entries(data.durations())));
  }

  coveringTests(filePath: string, lines: readonly number[]): readonly string[] {
    return testsForLines(this.#lines, sourceKey(this.#root, filePath), lines);
  }

  durationMs(testFiles: readonly string[]): number {
    return sumDurations(this.#durations, testFiles);
  }

  totalDurationMs(): number {
    return sumDurations(this.#durations, [...this.#durations.keys()]);
  }
}

function testsForLines(
  lines: ReadonlyMap<string, ReadonlyMap<number, readonly string[]>>,
  filePath: string,
  wanted: readonly number[],
): readonly string[] {
  const byLine = lines.get(filePath);
  if (byLine === undefined) return [];
  const tests = new Set<string>();
  for (const line of wanted) {
    const hits = byLine.get(line);
    if (hits === undefined) continue;
    for (const test of hits) tests.add(test);
  }
  return [...tests].sort();
}

function sumDurations(
  durations: ReadonlyMap<string, number>,
  testFiles: readonly string[],
): number {
  let sum = 0;
  for (const file of testFiles) sum += durations.get(file) ?? 0;
  return sum;
}

function sourceKey(root: string, filePath: string): string {
  const abs = isAbsolute(filePath) ? filePath : join(root, filePath);
  return normalizeKey(relative(root, abs));
}

function normalizeKey(filePath: string): string {
  const posix = filePath.replaceAll("\\", "/");
  return posix.startsWith("./") ? posix.slice(2) : posix;
}
