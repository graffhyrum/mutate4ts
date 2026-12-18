export class Capture {
  readonly #exitCode: number;
  readonly #stdout: string;
  readonly #stderr: string;

  constructor(exitCode: number, stdout: string, stderr: string) {
    this.#exitCode = exitCode;
    this.#stdout = stdout;
    this.#stderr = stderr;
  }

  get exitCode() {
    return this.#exitCode;
  }

  get stdout() {
    return this.#stdout;
  }

  get stderr() {
    return this.#stderr;
  }
}

export type CaptureOptions = {
  readonly env?: Readonly<Record<string, string>>;
  readonly live?: boolean;
};

export async function capture(argv: readonly string[], options: CaptureOptions = {}) {
  const proc = spawnCaptured(argv, options);

  if (proc instanceof Capture) return proc;

  const [stdout, stderr, exitCode] = await Promise.all([
    readStream(proc.stdout),
    readStream(proc.stderr),
    proc.exited,
  ]);

  return new Capture(normalizeExitCode(exitCode), stdout, stderr);
}

export async function stream(argv: readonly string[], options: CaptureOptions = {}) {
  const proc = spawnCaptured(argv, { ...options, live: true });

  if (proc instanceof Capture) return failedStream(proc);

  return normalizeExitCode(await proc.exited);
}

function failedStream(proc: Capture) {
  if (proc.stderr.length > 0) process.stderr.write(proc.stderr);

  return proc.exitCode;
}

function spawnCaptured(argv: readonly string[], options: CaptureOptions) {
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

function isMissingExecutable(err: unknown) {
  return err instanceof Error && "code" in err && err.code === "ENOENT";
}

function normalizeExitCode(exitCode: number | null) {
  if (exitCode === null) return 1;

  return exitCode;
}

async function readStream(stream: ReadableStream<Uint8Array> | number | null | undefined) {
  if (stream == null || typeof stream === "number") return "";

  return new Response(stream).text();
}
