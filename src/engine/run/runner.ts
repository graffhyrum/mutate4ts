import { processRssKb } from "../speed/budget/budget.ts";

export class RunResult {
  readonly #exitCode: number;
  readonly #timedOut: boolean;
  readonly #stdout: string;
  readonly #stderr: string;
  readonly #peakRssKb: number;

  constructor(exitCode: number, timedOut: boolean, stdout: string, stderr: string, peakRssKb = 0) {
    this.#exitCode = exitCode;
    this.#timedOut = timedOut;
    this.#stdout = stdout;
    this.#stderr = stderr;
    this.#peakRssKb = peakRssKb;
  }

  get exitCode(): number {
    return this.#exitCode;
  }

  get timedOut(): boolean {
    return this.#timedOut;
  }

  get stdout(): string {
    return this.#stdout;
  }

  get stderr(): string {
    return this.#stderr;
  }

  get peakRssKb(): number {
    return this.#peakRssKb;
  }
}

function runTestCommand(
  command: readonly string[],
  timeoutMs: number,
  opts: { readonly cwd?: string } = {},
): RunResult {
  const result = Bun.spawnSync([...command], {
    timeout: timeoutMs,
    // Own session so a timeout can signal the whole tree, not only the direct child.
    detached: true,
    killSignal: "SIGKILL",
    cwd: opts.cwd,
  });
  if (result.exitedDueToTimeout) killProcessGroup(result.pid);
  return new RunResult(
    result.exitCode,
    result.exitedDueToTimeout ?? false,
    result.stdout.toString(),
    result.stderr.toString(),
  );
}

export async function runTestCommandAsync(
  command: readonly string[],
  timeoutMs: number,
  opts: { readonly cwd?: string } = {},
): Promise<RunResult> {
  const proc = Bun.spawn([...command], {
    cwd: opts.cwd,
    detached: true,
    stdout: "pipe",
    stderr: "pipe",
  });
  let timedOut = false;
  let peakRssKb = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sampler = setInterval(() => {
    void processRssKb(proc.pid).then((kb) => {
      peakRssKb = Math.max(peakRssKb, kb);
    });
  }, 50);
  const expired = new Promise<void>((resolve) => {
    timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(proc.pid);
      resolve();
    }, timeoutMs);
  });
  try {
    await Promise.race([proc.exited.then(() => undefined), expired]);
  } finally {
    clearInterval(sampler);
    if (timer !== undefined) clearTimeout(timer);
  }
  if (timedOut) await Promise.allSettled([proc.exited]);
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return new RunResult(timedOut ? 1 : (proc.exitCode ?? 1), timedOut, stdout, stderr, peakRssKb);
}

export function killProcessGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (err) {
    if (!isMissingProcess(err)) throw err;
  }
}

export function isMissingProcess(err: unknown): boolean {
  return err instanceof Error && "code" in err && err.code === "ESRCH";
}

export { runTestCommand };
