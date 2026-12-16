#!/usr/bin/env bun
import { lstat, readdir, readlink } from "node:fs/promises";
import { extname, join, sep } from "node:path";
import { parseArgs } from "node:util";
import { counts, parseOutcomes } from "./compare.ts";

export type Outcome = "KILLED" | "SURVIVED" | "TIMEOUT" | "ERROR";

export type MeasureInput = {
  readonly label: string;
  readonly engine: string;
  readonly target: string;
  readonly files: readonly string[];
  readonly concurrency: number;
  readonly noCache: boolean;
  readonly out: string;
};

type MeasureData = {
  readonly label: string;
  readonly wallMs: number;
  readonly exitCode: number;
  readonly counts: Record<Outcome, number>;
  readonly outcomes: Record<string, Outcome>;
  readonly treeChanges: readonly string[];
  readonly inPlaceWrites: readonly string[];
  readonly peakRunRssKb: number;
  readonly peakRunProcesses: number;
  readonly minMemAvailableKb: number;
};

export class MeasureReport {
  readonly #data: MeasureData;

  constructor(data: MeasureData) {
    this.#data = data;
  }

  label(): string {
    return this.#data.label;
  }

  wallMs(): number {
    return this.#data.wallMs;
  }

  exitCode(): number {
    return this.#data.exitCode;
  }

  counts(): Record<Outcome, number> {
    return this.#data.counts;
  }

  outcomes(): ReadonlyMap<string, Outcome> {
    return new Map(Object.entries(this.#data.outcomes));
  }

  treeChanges(): readonly string[] {
    return this.#data.treeChanges;
  }

  inPlaceWrites(): readonly string[] {
    return this.#data.inPlaceWrites;
  }

  peakRunRssKb(): number {
    return this.#data.peakRunRssKb;
  }

  peakRunProcesses(): number {
    return this.#data.peakRunProcesses;
  }

  minMemAvailableKb(): number {
    return this.#data.minMemAvailableKb;
  }

  toJSON(): MeasureData {
    return this.#data;
  }
}

const SAMPLE_MS = 100;
const WATCH_MS = 25;
const WATCH_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts"]);

const HELP = `Usage: bun scripts/bench/measure.ts --label <name> --engine <dir> --target <dir> --files <list> --out <dir> [--concurrency <n>] [--no-cache]`;

async function main(): Promise<void> {
  const parsed = parseArgs({
    args: process.argv.slice(2),
    options: {
      label: { type: "string" },
      engine: { type: "string" },
      target: { type: "string" },
      files: { type: "string" },
      out: { type: "string" },
      concurrency: { type: "string" },
      "no-cache": { type: "boolean" },
      help: { type: "boolean" },
    },
    strict: true,
  });
  const v = parsed.values;
  if (v.help === true) {
    console.log(HELP);
    return;
  }
  if (
    v.label === undefined ||
    v.engine === undefined ||
    v.target === undefined ||
    v.files === undefined ||
    v.out === undefined
  ) {
    console.error(HELP);
    process.exit(2);
  }
  const report = await measureRun({
    label: v.label,
    engine: v.engine,
    target: v.target,
    files: v.files.split(",").filter((file) => file.length > 0),
    concurrency: v.concurrency === undefined ? 4 : Number(v.concurrency),
    noCache: v["no-cache"] === true,
    out: v.out,
  });
  console.log(
    `${report.label()}: ${(report.wallMs() / 1000).toFixed(2)}s exit=${report.exitCode()} ` +
      `killed=${report.counts().KILLED} survived=${report.counts().SURVIVED} ` +
      `peakRss=${Math.round(report.peakRunRssKb() / 1024)}MiB procs=${report.peakRunProcesses()} ` +
      `minAvail=${Math.round(report.minMemAvailableKb() / 1024)}MiB ` +
      `treeChanges=${report.treeChanges().length} inPlace=${report.inPlaceWrites().length}`,
  );
}

export async function measureRun(input: MeasureInput): Promise<MeasureReport> {
  const before = await snapshotTree(input.target);
  const watched = new Map<string, string>();
  for (const [file, hash] of before) {
    if (file.split(sep).some((part) => part.startsWith("."))) continue;
    if (!WATCH_EXTENSIONS.has(extname(file))) continue;
    watched.set(file, hash);
  }

  let peakRunRssKb = 0;
  let peakRunProcesses = 0;
  let minMemAvailableKb = Number.POSITIVE_INFINITY;
  const inPlaceWrites = new Set<string>();
  let sampling = false;

  const sample = async (): Promise<void> => {
    if (sampling) return;
    sampling = true;
    try {
      const [mem, run] = await Promise.all([memAvailableKb(), sampleRunMemory(input.engine)]);
      minMemAvailableKb = Math.min(minMemAvailableKb, mem);
      peakRunRssKb = Math.max(peakRunRssKb, run.rssKb);
      peakRunProcesses = Math.max(peakRunProcesses, run.count);
    } finally {
      sampling = false;
    }
  };

  const watch = async (): Promise<void> => {
    await Promise.all(
      [...watched].map(async ([file, hash]) => {
        const bytes = new Uint8Array(
          await Bun.file(join(input.target, file))
            .arrayBuffer()
            .catch(() => new ArrayBuffer(0)),
        );
        const now = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
        if (now !== hash) inPlaceWrites.add(file);
      }),
    );
  };

  const memoryTimer = setInterval(() => void sample(), SAMPLE_MS);
  const watchTimer = setInterval(() => void watch(), WATCH_MS);
  const argv = [
    process.execPath,
    join(input.engine, "src/index.ts"),
    "--test-command",
    "bun test",
    "--concurrency",
    String(input.concurrency),
    ...(input.noCache ? ["--no-cache"] : []),
    ...input.files.flatMap((file) => ["--files", file]),
  ];
  const started = performance.now();
  const proc = Bun.spawn(argv, { cwd: input.target, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const exitCode = await proc.exited;
  const wallMs = performance.now() - started;
  clearInterval(memoryTimer);
  clearInterval(watchTimer);
  await Promise.all([sample(), watch()]);

  const outcomes = parseOutcomes(stdout);
  const report = new MeasureReport({
    label: input.label,
    wallMs,
    exitCode,
    counts: counts(outcomes),
    outcomes: Object.fromEntries(outcomes),
    treeChanges: diffTrees(before, await snapshotTree(input.target)),
    inPlaceWrites: [...inPlaceWrites].sort(),
    peakRunRssKb,
    peakRunProcesses,
    minMemAvailableKb: Number.isFinite(minMemAvailableKb) ? minMemAvailableKb : 0,
  });
  await Bun.write(join(input.out, `${input.label}.json`), JSON.stringify(report, null, 2));
  await Bun.write(join(input.out, `${input.label}.log`), `${stdout}\n${stderr}`);
  return report;
}

export async function snapshotTree(root: string): Promise<Map<string, string>> {
  const entries = await readdir(root, { recursive: true });
  const out = new Map<string, string>();
  await Promise.all(
    entries.map(async (rel) => {
      if (rel.split(sep)[0] === ".git") return;
      const abs = join(root, rel);
      const info = await lstat(abs).catch(() => null);
      if (info === null) return;
      if (info.isSymbolicLink()) {
        out.set(rel, `link:${await readlink(abs).catch(() => "gone")}`);
        return;
      }
      if (!info.isFile()) return;
      const bytes = new Uint8Array(await Bun.file(abs).arrayBuffer());
      out.set(rel, new Bun.CryptoHasher("sha256").update(bytes).digest("hex"));
    }),
  );
  return out;
}

export function diffTrees(
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): string[] {
  const changes: string[] = [];
  for (const [key, value] of after) {
    const prior = before.get(key);
    if (prior === undefined) changes.push(`added:${key}`);
    else if (prior !== value) changes.push(`changed:${key}`);
  }
  for (const key of before.keys()) if (!after.has(key)) changes.push(`removed:${key}`);
  return changes.sort();
}

async function memAvailableKb(): Promise<number> {
  const text = await Bun.file("/proc/meminfo").text();
  const match = /^MemAvailable:\s+(\d+) kB/m.exec(text);
  return match?.[1] === undefined ? 0 : Number(match[1]);
}

async function sampleRunMemory(engine: string): Promise<{ rssKb: number; count: number }> {
  const pids = (await readdir("/proc").catch(() => [])).filter((name) => /^\d+$/.test(name));
  let rssKb = 0;
  let count = 0;
  await Promise.all(
    pids.map(async (pid) => {
      const base = `/proc/${pid}`;
      const [cwd, cmdline] = await Promise.all([
        readlink(join(base, "cwd")).catch(() => null),
        Bun.file(join(base, "cmdline"))
          .text()
          .catch(() => ""),
      ]);
      const isWorker = cwd !== null && cwd.includes("mutate4ts-sandbox-");
      const isEngine = cmdline.includes("src/index.ts") && cmdline.includes(engine);
      if (!isWorker && !isEngine) return;
      const statm = await Bun.file(join(base, "statm"))
        .text()
        .catch(() => null);
      const pages = statm === null ? Number.NaN : Number(statm.split(" ")[1]);
      if (!Number.isFinite(pages)) return;
      count += 1;
      rssKb += pages * 4;
    }),
  );
  return { rssKb, count };
}

if (import.meta.main) await main();
