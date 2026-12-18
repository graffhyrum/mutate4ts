export class StreamCaptureResult {
  readonly #ok: boolean;
  readonly #text: string;
  readonly #error: unknown;

  private constructor(ok: boolean, text: string, error: unknown) {
    this.#ok = ok;
    this.#text = text;
    this.#error = error;
  }

  static okResult(text: string): StreamCaptureResult {
    return new StreamCaptureResult(true, text, undefined);
  }

  static errorResult(text: string, error: unknown): StreamCaptureResult {
    return new StreamCaptureResult(false, text, error);
  }

  get ok(): boolean {
    return this.#ok;
  }

  get text(): string {
    return this.#text;
  }

  get error(): unknown {
    return this.#error;
  }
}

type ByteStreamReader = {
  read: () => Promise<{ readonly done: boolean; readonly value?: Uint8Array }>;
  cancel: () => Promise<unknown>;
};

type WaitWithTimeoutInput = {
  readonly reader: ByteStreamReader;
  readonly finished: Promise<StreamCaptureResult>;
  readonly parts: readonly string[];
  readonly timeoutMs: number;
};

export class StreamCapture {
  readonly #reader: ByteStreamReader | undefined;
  readonly #finished: Promise<StreamCaptureResult>;
  readonly #parts: string[];

  constructor(stream: ReadableStream<Uint8Array> | number | null | undefined) {
    this.#parts = [];
    if (stream == null || typeof stream === "number") {
      this.#reader = undefined;
      this.#finished = Promise.resolve(StreamCaptureResult.okResult(""));
      return;
    }
    const decoder = new TextDecoder();
    const reader = stream.getReader();
    this.#reader = reader;
    this.#finished = drainReader(reader, decoder, this.#parts);
  }

  wait(timeoutMs: number | null): Promise<StreamCaptureResult> {
    if (timeoutMs === null) return this.#finished;
    if (this.#reader === undefined) return this.#finished;
    return waitWithTimeout({
      reader: this.#reader,
      finished: this.#finished,
      parts: this.#parts,
      timeoutMs,
    });
  }
}

function waitWithTimeout({
  reader,
  finished,
  parts,
  timeoutMs,
}: WaitWithTimeoutInput): Promise<StreamCaptureResult> {
  return new Promise((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout>;
    const finish = (result: StreamCaptureResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    timer = setTimeout(() => {
      void reader.cancel().then(
        () => finish(StreamCaptureResult.okResult(parts.join(""))),
        (error: unknown) => finish(StreamCaptureResult.errorResult(parts.join(""), error)),
      );
    }, timeoutMs);
    void finished.then(finish);
  });
}

async function drainReader(
  reader: ByteStreamReader,
  decoder: TextDecoder,
  parts: string[],
): Promise<StreamCaptureResult> {
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value !== undefined) parts.push(decoder.decode(value, { stream: true }));
    }
    const tail = decoder.decode();
    if (tail.length > 0) parts.push(tail);
    return StreamCaptureResult.okResult(parts.join(""));
  } catch (error) {
    return StreamCaptureResult.errorResult(parts.join(""), error);
  }
}
