import { join } from "node:path";
import { EXIT_CODES, StepOutcome, type InterruptSignal } from "./step-result.ts";
import { StreamCapture, type StreamCaptureResult } from "./stream-capture.ts";

const ROOT = join(import.meta.dir, "..");
const ABORT_DRAIN_TIMEOUT_MS = 250;
const DEFAULT_KILL_TIMEOUT_MS = 3000;

export type CommandStepOptions = {
  readonly cwd?: string;
  readonly signal?: AbortSignal;
  readonly interruptSignal?: InterruptSignal;
  readonly killTimeoutMs?: number | null;
  readonly env?: Record<string, string | undefined>;
  readonly live?: boolean;
  readonly kill?: (pid: number, signal: string | number) => true;
  readonly capture?: (stream: ReadableStream<Uint8Array> | number | null | undefined) => {
    readonly wait: (timeoutMs: number | null) => Promise<StreamCaptureResult>;
  };
};

type CommandSpawn =
  | { readonly ok: true; readonly proc: ReturnType<typeof Bun.spawn> }
  | { readonly ok: false; readonly outcome: StepOutcome };

type CommandOutput = {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
  readonly error: unknown;
};

type AbortWatch = {
  readonly wasAborted: () => boolean;
  readonly dispose: () => Promise<void>;
};

export function runCommandStep(
  argv: readonly string[],
  options: CommandStepOptions = {},
): Promise<StepOutcome> {
  if (options.signal?.aborted) return Promise.resolve(StepOutcome.cancelled());
  const spawned = spawnCommand(argv, options);
  if (!spawned.ok) return Promise.resolve(spawned.outcome);
  return options.live === true
    ? captureLive(spawned.proc, options)
    : captureCommand(spawned.proc, options);
}

function spawnCommand(argv: readonly string[], options: CommandStepOptions): CommandSpawn {
  const live = options.live === true;
  try {
    const proc = Bun.spawn([...argv], {
      cwd: options.cwd ?? ROOT,
      stdout: live ? "inherit" : "pipe",
      stderr: live ? "inherit" : "pipe",
      detached: true,
      env: commandEnv(options.env),
    });
    return { ok: true, proc };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      outcome: StepOutcome.failed(EXIT_CODES.spawnError, "", `${message}\n`, message),
    };
  }
}

async function captureLive(
  proc: ReturnType<typeof Bun.spawn>,
  options: CommandStepOptions,
): Promise<StepOutcome> {
  const watch = watchAbort(proc, options);
  try {
    const exitCode = await proc.exited;
    if (watch.wasAborted()) return StepOutcome.cancelled();
    if (exitCode === 0) return StepOutcome.passed();
    return StepOutcome.failed(exitCode, "", "");
  } finally {
    await watch.dispose();
  }
}

async function captureCommand(
  proc: ReturnType<typeof Bun.spawn>,
  options: CommandStepOptions,
): Promise<StepOutcome> {
  const watch = watchAbort(proc, options);
  const makeCapture =
    options.capture ??
    ((stream: ReadableStream<Uint8Array> | number | null | undefined) => new StreamCapture(stream));
  const stdoutCapture = makeCapture(proc.stdout);
  const stderrCapture = makeCapture(proc.stderr);
  try {
    const exitCode = await proc.exited;
    const aborted = watch.wasAborted();
    const output = await collectCommandOutput(stdoutCapture, stderrCapture, () =>
      watch.wasAborted(),
    );
    return commandOutcome(exitCode, output, watch.wasAborted());
  } finally {
    await watch.dispose();
  }
}

function watchAbort(proc: ReturnType<typeof Bun.spawn>, options: CommandStepOptions): AbortWatch {
  const signal = options.signal;
  const interruptSignal = options.interruptSignal ?? "SIGTERM";
  const killTimeoutMs =
    options.killTimeoutMs === undefined ? DEFAULT_KILL_TIMEOUT_MS : options.killTimeoutMs;
  let aborted = false;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  let deadline = 0;
  const kill =
    options.kill ?? ((pid: number, signal: string | number) => process.kill(pid, signal));
  const onAbort = () => {
    aborted = true;
    signalProcessGroup(proc, interruptSignal, kill);
    if (killTimeoutMs !== null) {
      deadline = Date.now() + killTimeoutMs;
      killTimer = setTimeout(() => signalProcessGroup(proc, "SIGKILL", kill), killTimeoutMs);
    }
  };
  if (signal?.aborted) onAbort();
  else signal?.addEventListener("abort", onAbort, { once: true });
  return {
    wasAborted: () => aborted,
    dispose: async () => {
      signal?.removeEventListener("abort", onAbort);
      if (killTimer === undefined) return;
      while (processGroupAlive(proc.pid, kill) && Date.now() < deadline) await Bun.sleep(10);
      clearTimeout(killTimer);
    },
  };
}

function processGroupAlive(
  pid: number,
  kill: (pid: number, signal: string | number) => true,
): boolean {
  try {
    kill(-pid, 0);
    return true;
  } catch (error) {
    return !isMissingProcess(error);
  }
}

function isMissingProcess(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ESRCH";
}

async function collectCommandOutput(
  stdoutCapture: { readonly wait: (timeoutMs: number | null) => Promise<StreamCaptureResult> },
  stderrCapture: { readonly wait: (timeoutMs: number | null) => Promise<StreamCaptureResult> },
  isAborted: () => boolean,
): Promise<CommandOutput> {
  const timeout = isAborted() ? ABORT_DRAIN_TIMEOUT_MS : null;
  const [stdout, stderr] = await Promise.all([
    stdoutCapture.wait(timeout),
    stderrCapture.wait(timeout),
  ]);
  if (isAborted()) return { ok: true, stdout: stdout.text, stderr: stderr.text, error: undefined };
  if (stdout.ok && stderr.ok)
    return { ok: true, stdout: stdout.text, stderr: stderr.text, error: undefined };
  return {
    ok: false,
    stdout: stdout.text,
    stderr: stderr.text,
    error: stdout.ok ? stderr.error : stdout.error,
  };
}

function commandOutcome(exitCode: number, output: CommandOutput, aborted: boolean): StepOutcome {
  if (aborted) return StepOutcome.cancelled(output.stdout, output.stderr);
  if (!output.ok) {
    const message = output.error instanceof Error ? output.error.message : String(output.error);
    const separator = output.stderr.length > 0 && !output.stderr.endsWith("\n") ? "\n" : "";
    return StepOutcome.failed(
      EXIT_CODES.unexpectedError,
      output.stdout,
      `${output.stderr}${separator}${message}\n`,
    );
  }
  if (exitCode === 0) return StepOutcome.passed();
  return StepOutcome.failed(exitCode, output.stdout, output.stderr);
}

function signalProcessGroup(
  proc: ReturnType<typeof Bun.spawn>,
  signal: InterruptSignal | "SIGKILL",
  kill: (pid: number, signal: string | number) => true,
): void {
  try {
    kill(-proc.pid, signal);
  } catch {
    proc.kill(signal);
  }
}

function commandEnv(
  extra: Record<string, string | undefined> = {},
): Record<string, string | undefined> {
  const env = { ...process.env, ...extra };
  const localBin = join(ROOT, "node_modules", ".bin");
  const path = env.PATH ?? "";
  if (!path.split(":").includes(localBin))
    env.PATH = path.length > 0 ? `${localBin}:${path}` : localBin;
  return env;
}
