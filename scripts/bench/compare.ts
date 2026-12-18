#!/usr/bin/env bun
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

type Outcome = "KILLED" | "SURVIVED" | "TIMEOUT" | "ERROR";
type Run = {
  readonly engine: string;
  readonly wallMs: number;
  readonly outcomes: ReadonlyMap<string, Outcome>;
  readonly exitCode: number;
};
type Report = {
  readonly label: string;
  readonly files: readonly string[];
  readonly runs: readonly {
    readonly engine: string;
    readonly wallMs: number;
    readonly exitCode: number;
    readonly counts: Record<Outcome, number>;
  }[];
  readonly mismatches: readonly string[];
};

const HELP = `Usage: bun scripts/bench/compare.ts [options]

  --old <dir>        Old engine checkout (default: /tmp/opencode/mutate4ts-old)
  --new <dir>        New engine checkout (default: current repository)
  --target <dir>     Project to mutate (required)
  --files <list>     Comma-separated source files (required)
  --concurrency <n>  New engine workers (default: 4)
  --out <dir>        Result directory (required)
  --label <name>     Run label (default: bench)
`;

type Config = {
  old: string;
  new: string;
  target: string;
  files: readonly string[];
  concurrency: number;
  out: string;
  label: string;
};

function config(argv: readonly string[]): Config {
  const parsed = parseArgs({
    args: [...argv],
    options: {
      old: { type: "string" },
      new: { type: "string" },
      target: { type: "string" },
      files: { type: "string" },
      concurrency: { type: "string" },
      out: { type: "string" },
      label: { type: "string" },
      help: { type: "boolean" },
    },
    strict: true,
  });
  const v = parsed.values;
  if (v.help === true) {
    console.log(HELP);
    process.exit(0);
  }
  if (
    v.target === undefined ||
    v.files === undefined ||
    v.out === undefined ||
    v.old === undefined ||
    v.new === undefined
  ) {
    console.error(HELP);
    process.exit(2);
  }
  const concurrency = v.concurrency === undefined ? 4 : Number(v.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    console.error("--concurrency must be a positive integer");
    process.exit(2);
  }
  return {
    old: v.old,
    new: v.new,
    target: v.target,
    files: v.files.split(",").filter((file) => file.length > 0),
    concurrency,
    out: v.out,
    label: v.label ?? "bench",
  };
}

async function main(cfg: Config): Promise<void> {
  const bun = process.execPath;
  mkdirSync(cfg.out, { recursive: true });
  const runs: Run[] = [];
  const originals = new Map<string, string>();
  await Promise.all(
    cfg.files.map(async (file) =>
      originals.set(file, await Bun.file(join(cfg.target, file)).text()),
    ),
  );

  const old = await runEngine(bun, cfg.old, cfg, false, "old");
  runs.push(old);
  await restore(cfg.target, originals);
  const cold = await runEngine(bun, cfg.new, cfg, true, "new-cold");
  runs.push(cold);
  const warm = await runEngine(bun, cfg.new, cfg, false, "new-warm");
  runs.push(warm);
  await restore(cfg.target, originals);
  await unchanged(cfg.target, originals);
  rmSync(join(cfg.target, ".mutate4ts-cache"), { recursive: true, force: true });

  const baseline = old.outcomes;
  const report: Report = {
    label: cfg.label,
    files: cfg.files,
    runs: runs.map((run) => ({
      engine: run.engine,
      wallMs: Math.round(run.wallMs),
      exitCode: run.exitCode,
      counts: counts(run.outcomes),
    })),
    mismatches: mismatchRows(baseline, runs),
  };
  await Bun.write(join(cfg.out, `${cfg.label}.json`), JSON.stringify(report, null, 2));
  console.log(markdown(report));
}

async function runEngine(
  bun: string,
  engine: string,
  cfg: Config,
  cold: boolean,
  label: string,
): Promise<Run> {
  const argv = [
    bun,
    join(engine, "src/index.ts"),
    "--test-command",
    "bun test",
    ...(label === "old" ? [] : ["--concurrency", String(cfg.concurrency)]),
    ...(cold ? ["--no-cache"] : []),
    ...cfg.files.flatMap((file) => ["--files", file]),
  ];
  const started = performance.now();
  const proc = Bun.spawn(argv, { cwd: cfg.target, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const exitCode = await proc.exited;
  await Bun.write(join(cfg.out, `${cfg.label}-${label}.log`), `${stdout}\n${stderr}`);
  return {
    engine: label,
    wallMs: performance.now() - started,
    outcomes: parseOutcomes(stdout),
    exitCode,
  };
}

function parseOutcomes(output: string): Map<string, Outcome> {
  const outcomes = new Map<string, Outcome>();
  const seen = new Map<string, number>();
  const line = /^\[\d+\/\d+\]\s+(KILLED|SURVIVED|TIMEOUT|ERROR)\s+(\S+):(\d+)\s+(\S.*)$/;
  for (const row of output.split("\n")) {
    const match = line.exec(row.trim());
    if (match === null) continue;
    const status = match[1];
    const file = match[2];
    const number = match[3];
    if (file === undefined || number === undefined) continue;
    if (status !== "KILLED" && status !== "SURVIVED" && status !== "TIMEOUT" && status !== "ERROR")
      continue;
    const key = `${file}:${number} ${stripNoCoverage(match[4] ?? "")}`;
    const occurrence = (seen.get(key) ?? 0) + 1;
    seen.set(key, occurrence);
    outcomes.set(`${key}#${occurrence}`, status);
  }
  return outcomes;
}

function stripNoCoverage(text: string): string {
  const marker = "(no coverage)";
  if (!text.endsWith(marker)) return text;
  const head = text.slice(0, -marker.length);
  const stripped = head.trimEnd();
  return stripped.length === head.length ? text : stripped;
}

function counts(outcomes: ReadonlyMap<string, Outcome>): Record<Outcome, number> {
  const out: Record<Outcome, number> = { KILLED: 0, SURVIVED: 0, TIMEOUT: 0, ERROR: 0 };
  for (const status of outcomes.values()) out[status] += 1;
  return out;
}

function mismatchRows(baseline: ReadonlyMap<string, Outcome>, runs: readonly Run[]): string[] {
  const rows: string[] = [];
  for (const run of runs) {
    for (const [key, status] of baseline) {
      const got = run.outcomes.get(key);
      if (got !== status)
        rows.push(`${run.engine}: ${key} old=${status} ${run.engine}=${got ?? "MISSING"}`);
    }
    for (const key of run.outcomes.keys()) {
      if (!baseline.has(key)) rows.push(`${run.engine}: ${key} old=MISSING ${run.engine}=present`);
    }
  }
  return rows;
}

function markdown(report: Report): string {
  const lines = [
    `## ${report.label}`,
    "",
    "| Engine | Wall time | Exit | Killed | Survived | Timeout | Error |",
    "| ------ | --------- | ---- | ------ | -------- | ------- | ----- |",
    ...report.runs.map((run) => {
      const seconds = (run.wallMs / 1000).toFixed(1);
      return `| ${run.engine} | ${seconds}s | ${run.exitCode} | ${run.counts.KILLED} | ${run.counts.SURVIVED} | ${run.counts.TIMEOUT} | ${run.counts.ERROR} |`;
    }),
    "",
    `Per-mutant mismatches: ${report.mismatches.length}`,
    ...report.mismatches.slice(0, 40),
  ];
  return lines.join("\n");
}

async function restore(target: string, originals: ReadonlyMap<string, string>): Promise<void> {
  await Promise.all(
    [...originals].map(([file, content]) => Bun.write(join(target, file), content)),
  );
}

async function unchanged(target: string, originals: ReadonlyMap<string, string>): Promise<void> {
  const entries = [...originals];
  const actuals = await Promise.all(entries.map(([file]) => Bun.file(join(target, file)).text()));
  for (const [index, [file, content]] of entries.entries()) {
    if (actuals[index] !== content) throw new Error(`source changed on disk: ${file}`);
  }
}

if (import.meta.main) {
  const cfg = config(process.argv.slice(2));
  await main(cfg).catch((error: unknown) => {
    console.error(error);
    process.exit(1);
  });
}

export { parseOutcomes, counts, mismatchRows, markdown };
