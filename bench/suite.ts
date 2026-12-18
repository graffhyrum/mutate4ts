#!/usr/bin/env bun
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { makeFixture, sourceKeys } from "./project.fixture.ts";
import { measureRun, type MeasureReport, type Outcome } from "./measure.ts";

type Side = {
  readonly name: string;
  readonly engine: string;
  readonly noCache: boolean;
};

type Summary = {
  readonly name: string;
  readonly runs: number;
  readonly medianMs: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly counts: Record<Outcome, number>;
  readonly mismatches: readonly string[];
  readonly peakRssKb: number;
  readonly peakProcesses: number;
  readonly minMemAvailableKb: number;
  readonly treeChanges: readonly string[];
  readonly inPlaceWrites: readonly string[];
  readonly exitCodes: readonly number[];
};

const HELP = `Usage: bun bench/suite.ts --base <dir> --new <dir> --out <dir> [--target <dir>] [--tests <n>] [--sources <n>] [--concurrency <n>] [--repeat <n>] [--file <path>]`;

async function main(): Promise<void> {
  const parsed = parseArgs({
    args: process.argv.slice(2),
    options: {
      base: { type: "string" },
      new: { type: "string" },
      out: { type: "string" },
      target: { type: "string" },
      tests: { type: "string" },
      sources: { type: "string" },
      concurrency: { type: "string" },
      repeat: { type: "string" },
      file: { type: "string", multiple: true },
      help: { type: "boolean" },
    },
    strict: true,
  });
  const v = parsed.values;
  if (v.help === true) {
    console.log(HELP);
    return;
  }
  if (v.base === undefined || v.new === undefined || v.out === undefined) {
    console.error(HELP);
    process.exit(2);
  }
  const target = v.target ?? join(v.out, "target");
  const testCount = v.tests === undefined ? 12 : Number(v.tests);
  const sourceCount = v.sources === undefined ? 1 : Number(v.sources);
  const concurrency = v.concurrency === undefined ? 4 : Number(v.concurrency);
  const repeat = v.repeat === undefined ? 5 : Number(v.repeat);
  if (![testCount, sourceCount, concurrency, repeat].every((n) => Number.isInteger(n) && n >= 1)) {
    console.error("--tests, --concurrency and --repeat must be positive integers");
    process.exit(2);
  }
  await mkdir(v.out, { recursive: true });
  const generated = await makeFixture(target, testCount, sourceCount);
  const files = v.file ?? sourceKeys(sourceCount);
  const reports: MeasureReport[] = [];
  for (let iteration = 0; iteration < repeat; iteration++) {
    const coldBase: Side = { name: "base", engine: v.base, noCache: true };
    const coldNew: Side = { name: "new-cold", engine: v.new, noCache: true };
    const warmNew: Side = { name: "new-warm", engine: v.new, noCache: false };
    const sides = iteration % 2 === 0 ? [coldBase, coldNew, warmNew] : [coldNew, warmNew, coldBase];
    for (const side of sides) {
      const report = await measureRun({
        label: `${side.name}-${iteration}`,
        engine: side.engine,
        target,
        files,
        concurrency,
        noCache: side.noCache,
        out: v.out,
      });
      reports.push(report);
      console.log(
        `${report.label()}: ${(report.wallMs() / 1000).toFixed(2)}s ` +
          `exit=${report.exitCode()} killed=${report.counts().KILLED} survived=${report.counts().SURVIVED} ` +
          `peakRss=${Math.round(report.peakRunRssKb() / 1024)}MiB ` +
          `minAvail=${Math.round(report.minMemAvailableKb() / 1024)}MiB ` +
          `changes=${report.treeChanges().length} inPlace=${report.inPlaceWrites().length}`,
      );
    }
  }
  const baseline = baselineOutcomes(reports);
  const summaries = ["base", "new-cold", "new-warm"].map((name) =>
    summarize(
      name,
      reports.filter((r) => r.label().startsWith(`${name}-`)),
      baseline,
    ),
  );
  await Bun.write(
    join(v.out, "report.json"),
    JSON.stringify({ files, generated, summaries }, null, 2),
  );
  const markdown = render(summaries, { concurrency, repeat, testCount, sourceCount });
  await Bun.write(join(v.out, "report.md"), markdown);
  console.log(markdown);
}

function baselineOutcomes(reports: readonly MeasureReport[]): ReadonlyMap<string, Outcome> {
  const first = reports.find((r) => r.label().startsWith("base-"));
  return first?.outcomes() ?? new Map();
}

function summarize(
  name: string,
  runs: readonly MeasureReport[],
  baseline: ReadonlyMap<string, Outcome>,
): Summary {
  const walls = runs.map((r) => r.wallMs()).sort((a, b) => a - b);
  const mid = Math.floor(walls.length / 2);
  const median =
    walls.length % 2 === 0 ? ((walls[mid - 1] ?? 0) + (walls[mid] ?? 0)) / 2 : (walls[mid] ?? 0);
  const mismatches: string[] = [];
  for (const run of runs) {
    const outcomes = run.outcomes();
    for (const [key, status] of baseline) {
      if (outcomes.get(key) !== status)
        mismatches.push(
          `${run.label()}: ${key} base=${status} ${name}=${outcomes.get(key) ?? "MISSING"}`,
        );
    }
    for (const key of outcomes.keys()) {
      if (!baseline.has(key))
        mismatches.push(`${run.label()}: ${key} base=MISSING ${name}=present`);
    }
  }
  return {
    name,
    runs: runs.length,
    medianMs: Math.round(median),
    minMs: Math.round(walls[0] ?? 0),
    maxMs: Math.round(walls.at(-1) ?? 0),
    counts: runs[0]?.counts() ?? { KILLED: 0, SURVIVED: 0, TIMEOUT: 0, ERROR: 0 },
    mismatches,
    peakRssKb: Math.max(0, ...runs.map((r) => r.peakRunRssKb())),
    peakProcesses: Math.max(0, ...runs.map((r) => r.peakRunProcesses())),
    minMemAvailableKb: Math.min(...runs.map((r) => r.minMemAvailableKb())),
    treeChanges: [...new Set(runs.flatMap((r) => r.treeChanges()))].sort(),
    inPlaceWrites: [...new Set(runs.flatMap((r) => r.inPlaceWrites()))].sort(),
    exitCodes: runs.map((r) => r.exitCode()),
  };
}

function render(
  summaries: readonly Summary[],
  cfg: { concurrency: number; repeat: number; testCount: number; sourceCount: number },
): string {
  const lines = [
    `## Mutation run benchmark`,
    "",
    `concurrency=${cfg.concurrency} repeat=${cfg.repeat} testFiles=${cfg.testCount} sourceFiles=${cfg.sourceCount}`,
    "",
    "| Side | Runs | Median | Range | Peak RSS | Peak procs | Min available | Exit | Killed | Survived | Mismatches | Tree changes | In-place writes |",
    "| ---- | ---- | ------ | ----- | -------- | ---------- | ------------- | ---- | ------ | -------- | ---------- | ------------ | -------------- |",
  ];
  for (const s of summaries) {
    lines.push(
      `| ${s.name} | ${s.runs} | ${(s.medianMs / 1000).toFixed(2)}s | ` +
        `${(s.minMs / 1000).toFixed(2)}-${(s.maxMs / 1000).toFixed(2)}s | ` +
        `${Math.round(s.peakRssKb / 1024)}MiB | ${s.peakProcesses} | ` +
        `${Math.round(s.minMemAvailableKb / 1024)}MiB | ${s.exitCodes.join(",")} | ` +
        `${s.counts.KILLED} | ${s.counts.SURVIVED} | ${s.mismatches.length} | ` +
        `${s.treeChanges.length} | ${s.inPlaceWrites.length} |`,
    );
  }
  for (const s of summaries) {
    if (s.mismatches.length > 0) lines.push("", ...s.mismatches.slice(0, 40).map((m) => `- ${m}`));
    if (s.treeChanges.length > 0)
      lines.push("", ...s.treeChanges.slice(0, 40).map((c) => `- ${s.name}: ${c}`));
    if (s.inPlaceWrites.length > 0)
      lines.push("", ...s.inPlaceWrites.map((w) => `- ${s.name} IN-PLACE: ${w}`));
  }
  return `${lines.join("\n")}\n`;
}

if (import.meta.main) await main();
