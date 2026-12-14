import { appendMetric, type PushMetric } from "./metrics.ts";

const METRICS = ".vet-metrics.jsonl";

export async function main(
  argv: readonly string[],
  spawn: Spawn = bunSpawn,
  writeErr: (text: string) => void = writeStderr,
): Promise<number> {
  const name = argv[2];
  if (!isHookName(name)) {
    writeErr("pre-push: expected hook name pre-push or pre-merge-commit\n");
    return 2;
  }
  return runPushHook(name, spawn);
}

export async function runPushHook(
  hook: string,
  spawn: Spawn,
  record: (entry: PushMetric) => Promise<void> = recordMetric,
  now: () => number = Date.now,
): Promise<number> {
  const started = now();
  const exitCode = await spawn(["bun", "run", "vet"]);
  const finished = now();
  await record(pushRecord(hook, finished, finished - started, exitCode));
  return exitCode;
}

function pushRecord(
  hook: string,
  finished: number,
  durationMs: number,
  exitCode: number,
): PushMetric {
  return {
    timestamp: new Date(finished).toISOString(),
    hook,
    durationMs,
    exitCode,
  };
}

function isHookName(name: string | undefined): name is "pre-push" | "pre-merge-commit" {
  return name === "pre-push" || name === "pre-merge-commit";
}

export type Spawn = (argv: readonly string[]) => Promise<number>;

export async function bunSpawn(argv: readonly string[]): Promise<number> {
  const proc = Bun.spawn([...argv], {
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
  });
  return proc.exited;
}

function recordMetric(entry: PushMetric): Promise<void> {
  return appendMetric(METRICS, entry);
}

function writeStderr(text: string): void {
  process.stderr.write(text);
}

if (import.meta.main) process.exit(await main(process.argv));
