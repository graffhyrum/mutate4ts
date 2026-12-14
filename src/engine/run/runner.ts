export class RunResult {
  readonly #exitCode: number;
  readonly #timedOut: boolean;
  readonly #stdout: string;
  readonly #stderr: string;

  constructor(exitCode: number, timedOut: boolean, stdout: string, stderr: string) {
    this.#exitCode = exitCode;
    this.#timedOut = timedOut;
    this.#stdout = stdout;
    this.#stderr = stderr;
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

function killProcessGroup(pid: number): void {
  try {
    process.kill(-pid, "SIGKILL");
  } catch (err) {
    if (!isMissingProcess(err)) throw err;
  }
}

function isMissingProcess(err: unknown): boolean {
  return err instanceof Error && "code" in err && err.code === "ESRCH";
}

export { runTestCommand };
