import { appendMetric, type PreCommitMetric } from "./gate/metrics.ts";
import { bunSpawn, writeSelectionFiles } from "./gate/spawn.ts";
import { partialMessage, partialPaths, readSelection } from "./gate/staged.ts";

const METRICS = ".vet-metrics.jsonl";
const FORMAT_EXT = [
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
  ".json",
  ".jsonc",
  ".md",
  ".yml",
  ".yaml",
  ".toml",
  ".html",
  ".css",
];
const LINT_EXT = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"];

type Spawn = (argv: readonly string[]) => Promise<readonly [number, string, string]>;

type Outcome = {
  readonly exitCode: number;
  readonly fileCount: number;
  readonly failedStep: string | null;
};

type Command = {
  readonly label: string;
  readonly argv: readonly string[];
};

type Lists = {
  readonly filesPath: string;
  readonly renamesPath: string | undefined;
};

type Deps = {
  readonly spawn: Spawn;
  readonly writeLists: (files: string, renames: string) => Promise<readonly [string, string]>;
  readonly writeErr: (text: string) => void;
  readonly writeOut: (text: string) => void;
  readonly record: (entry: PreCommitMetric) => Promise<void>;
  readonly now: () => number;
};

export async function main(): Promise<number> {
  return runPreCommit(defaultDeps());
}

export async function runPreCommit(deps: Deps): Promise<number> {
  const started = deps.now();
  const outcome = await commitOutcome(deps);
  const finished = deps.now();
  await deps.record(commitRecord(finished, finished - started, outcome));
  return outcome.exitCode;
}

async function commitOutcome(deps: Deps): Promise<Outcome> {
  const status = await deps.spawn(statusArgv());
  const blocked = statusOutcome(status, deps.writeErr);
  if (blocked !== undefined) return blocked;
  const selected = await deps.spawn(selectorArgv());
  const refused = selectorOutcome(selected, deps.writeErr);
  if (refused !== undefined) return refused;
  const read = readSelection(selected[1]);
  if (typeof read === "string") return invalidSelection(read, deps.writeErr);
  if (read[0].length === 0) return clean(0);
  return gateOutcome(deps, read[0], read[1]);
}

function statusArgv(): readonly string[] {
  return ["git", "status", "--porcelain=v1"];
}

function selectorArgv(): readonly string[] {
  return ["file-selector", "--staged", "--format", "json"];
}

function statusOutcome(
  status: readonly [number, string, string],
  writeErr: (text: string) => void,
): Outcome | undefined {
  const [code, stdout, stderr] = status;
  if (code !== 0) {
    writeText(writeErr, stderr);
    return { exitCode: code, fileCount: 0, failedStep: "status" };
  }
  const partial = partialPaths(stdout);
  if (partial.length === 0) return undefined;
  writeErr(partialMessage(partial));
  return { exitCode: 1, fileCount: partial.length, failedStep: "partial-staging" };
}

function selectorOutcome(
  selected: readonly [number, string, string],
  writeErr: (text: string) => void,
): Outcome | undefined {
  const [code, , stderr] = selected;
  if (code === 0) return undefined;
  writeText(writeErr, stderr);
  return { exitCode: code, fileCount: 0, failedStep: "file-selector" };
}

function invalidSelection(message: string, writeErr: (text: string) => void): Outcome {
  writeErr(`${message}\n`);
  return { exitCode: 2, fileCount: 0, failedStep: "file-selector" };
}

async function gateOutcome(
  deps: Deps,
  files: readonly string[],
  renames: readonly string[],
): Promise<Outcome> {
  const lists = await listsFor(deps, files.filter(isLinted), renames);
  for (const command of commandsFor(files, lists)) {
    const [code, stdout, stderr] = await deps.spawn(command.argv);
    if (code === 0) continue;
    writeText(deps.writeOut, stdout);
    writeText(deps.writeErr, stderr);
    return { exitCode: code, fileCount: files.length, failedStep: command.label };
  }
  return clean(files.length);
}

function clean(fileCount: number): Outcome {
  return { exitCode: 0, fileCount, failedStep: null };
}

async function listsFor(
  deps: Deps,
  linted: readonly string[],
  renames: readonly string[],
): Promise<Lists | undefined> {
  if (linted.length === 0) return undefined;
  const written = await deps.writeLists(textList(linted), textList(renames));
  return {
    filesPath: written[0],
    renamesPath: renames.length === 0 ? undefined : written[1],
  };
}

export function commandRows(
  files: readonly string[],
  filesPath?: string,
  renamesPath?: string,
): readonly (readonly string[])[] {
  const lists = filesPath === undefined ? undefined : { filesPath, renamesPath };
  return commandsFor(files, lists).map(commandRow);
}

function commandRow(command: Command): readonly string[] {
  return [command.label, ...command.argv];
}

function commandsFor(files: readonly string[], lists: Lists | undefined): readonly Command[] {
  const commands: Command[] = [];
  pushFmt(commands, files.filter(isFormatted));
  if (lists === undefined) return commands;
  const renames = lists.renamesPath === undefined ? [] : ["--renames-from", lists.renamesPath];
  commands.push(lintCommand(files.filter(isLinted)));
  commands.push(filesCommand("stepdown-rule", stepdownArgv(lists.filesPath, renames)));
  commands.push(filesCommand("rule-validator", validatorArgv(lists.filesPath, renames)));
  return commands;
}

function pushFmt(commands: Command[], formatted: readonly string[]): void {
  if (formatted.length === 0) return;
  commands.push({
    label: "fmt",
    argv: [
      "bun",
      "fmt",
      "--no-script",
      "--check",
      "--no-error-on-unmatched-pattern",
      "--",
      ...formatted,
    ],
  });
}

function lintCommand(linted: readonly string[]): Command {
  return { label: "lint", argv: ["oxlint", "--type-aware", ...linted] };
}

function filesCommand(label: string, argv: readonly string[]): Command {
  return { label, argv };
}

function stepdownArgv(filesPath: string, renames: readonly string[]): readonly string[] {
  return ["stepdown-rule", "analyze", "--files-from", filesPath, ...renames];
}

function validatorArgv(filesPath: string, renames: readonly string[]): readonly string[] {
  return ["rule-validator", "--files-from", filesPath, ...renames];
}

function textList(lines: readonly string[]): string {
  if (lines.length === 0) return "";
  return `${lines.join("\n")}\n`;
}

function writeText(write: (text: string) => void, text: string): void {
  if (text === "") return;
  write(text);
}

function isFormatted(file: string): boolean {
  return FORMAT_EXT.includes(extensionOf(file));
}

function isLinted(file: string): boolean {
  return LINT_EXT.includes(extensionOf(file));
}

export function extensionOf(file: string): string {
  const base = baseName(file);
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "";
  return base.slice(dot);
}

function baseName(file: string): string {
  const slash = Math.max(file.lastIndexOf("/"), file.lastIndexOf("\\"));
  if (slash === -1) return file;
  return file.slice(slash + 1);
}

function commitRecord(finished: number, durationMs: number, outcome: Outcome): PreCommitMetric {
  return {
    timestamp: new Date(finished).toISOString(),
    hook: "pre-commit",
    durationMs,
    fileCount: outcome.fileCount,
    exitCode: outcome.exitCode,
    failedStep: outcome.failedStep,
  };
}

function defaultDeps(): Deps {
  return {
    spawn: bunSpawn,
    writeLists: writeSelectionFiles,
    writeErr: writeErr,
    writeOut: writeOut,
    record: recordMetric,
    now: Date.now,
  };
}

function recordMetric(entry: PreCommitMetric): Promise<void> {
  return appendMetric(METRICS, entry);
}

function writeErr(text: string): void {
  process.stderr.write(text);
}

function writeOut(text: string): void {
  process.stdout.write(text);
}

if (import.meta.main) process.exit(await main());
