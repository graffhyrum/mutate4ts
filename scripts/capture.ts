export class Capture {
  readonly #exitCode: number;
  readonly #stdout: string;
  readonly #stderr: string;

  constructor(exitCode: number, stdout: string, stderr: string) {
    this.#exitCode = exitCode;
    this.#stdout = stdout;
    this.#stderr = stderr;
  }

  get exitCode(): number {
    return this.#exitCode;
  }

  get stdout(): string {
    return this.#stdout;
  }

  get stderr(): string {
    return this.#stderr;
  }
}

export type CaptureOptions = {
  readonly env?: Readonly<Record<string, string>>;
  readonly live?: boolean;
};

export async function capture(
  argv: readonly string[],
  options: CaptureOptions = {},
): Promise<Capture> {
  const proc = spawnCaptured(argv, options);
  if (proc instanceof Capture) return proc;
  const [stdout, stderr, exitCode] = await Promise.all([
    readStream(proc.stdout),
    readStream(proc.stderr),
    proc.exited,
  ]);
  return new Capture(normalizeExitCode(exitCode), stdout, stderr);
}

// Live output for a long step. A buffered capture holds the whole log until
// exit, so a runner shutdown leaves an empty log and a growing buffer.
export async function stream(
  argv: readonly string[],
  options: CaptureOptions = {},
): Promise<number> {
  const proc = spawnCaptured(argv, { ...options, live: true });
  if (proc instanceof Capture) return failedStream(proc);
  return normalizeExitCode(await proc.exited);
}

function failedStream(proc: Capture): number {
  if (proc.stderr.length > 0) process.stderr.write(proc.stderr);
  return proc.exitCode;
}

function spawnCaptured(
  argv: readonly string[],
  options: CaptureOptions,
): ReturnType<typeof Bun.spawn> | Capture {
  const live = options.live === true;
  try {
    return Bun.spawn([...argv], {
      stdout: live ? "inherit" : "pipe",
      stderr: live ? "inherit" : "pipe",
      env: { ...process.env, ...options.env },
    });
  } catch (err) {
    if (!isMissingExecutable(err)) throw err;
    const message = err instanceof Error ? err.message : String(err);
    return new Capture(127, "", `${message}\n`);
  }
}

function isMissingExecutable(err: unknown): boolean {
  return err instanceof Error && "code" in err && err.code === "ENOENT";
}

function normalizeExitCode(exitCode: number | null): number {
  if (exitCode === null) return 1;
  return exitCode;
}

async function readStream(
  stream: ReadableStream<Uint8Array> | number | null | undefined,
): Promise<string> {
  if (stream == null || typeof stream === "number") return "";
  return new Response(stream).text();
}
