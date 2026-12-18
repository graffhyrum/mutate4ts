import {
  admitWorkers,
  MemorySnapshot,
  readMemorySnapshot,
  RESERVE_KB,
  slotCapacity,
} from "./memory.ts";

const INITIAL_WORKER_KB = 256 * 1024;
const POLL_MS = 100;
const MAX_WAIT_MS = 60_000;

export function splitWorkers(admitted: number, fileCount: number) {
  const filesAtOnce = Math.max(1, Math.min(admitted, fileCount));

  return [filesAtOnce, Math.max(1, Math.floor(admitted / filesAtOnce))];
}

export class MemoryGate {
  #perWorkerKb: number;
  readonly #reserveKb: number;
  readonly #maxWaitMs: number;
  readonly #snapshot: () => Promise<MemorySnapshot>;
  #active = 0;
  #chain: Promise<void> = Promise.resolve();

  constructor(
    opts: {
      readonly perWorkerKb?: number;
      readonly reserveKb?: number;
      readonly maxWaitMs?: number;
      readonly snapshot?: () => Promise<MemorySnapshot>;
    } = {},
  ) {
    this.#perWorkerKb = opts.perWorkerKb ?? INITIAL_WORKER_KB;
    this.#reserveKb = opts.reserveKb ?? RESERVE_KB;
    this.#maxWaitMs = opts.maxWaitMs ?? MAX_WAIT_MS;
    this.#snapshot = opts.snapshot ?? readMemorySnapshot;
  }

  perWorkerKb() {
    return this.#perWorkerKb;
  }

  observe(peakRssKb: number) {
    if (peakRssKb > 0) this.#perWorkerKb = Math.max(this.#perWorkerKb, Math.ceil(peakRssKb * 1.25));
  }

  async admit(requested: number) {
    return admitWorkers({
      requested,
      snapshot: await this.#snapshot(),
      perWorkerKb: this.#perWorkerKb,
      reserveKb: this.#reserveKb,
    });
  }

  acquire(signal?: AbortSignal) {
    if (signal?.aborted) return Promise.reject(new Error("memory budget: cancelled"));

    const run = this.#chain.then(() => this.waitForSlot(signal));

    this.#chain = run.then(
      () => undefined,
      () => undefined,
    );

    return run;
  }

  release() {
    this.#active = Math.max(0, this.#active - 1);
  }

  private async waitForSlot(signal?: AbortSignal) {
    const started = Date.now();

    for (;;) {
      if (signal?.aborted) throw new Error("memory budget: cancelled");

      const snapshot = await this.#snapshot();

      const capacity = slotCapacity(snapshot, this.#perWorkerKb, this.#reserveKb);

      if (this.#active < capacity) {
        this.#active += 1;

        return;
      }

      if (Date.now() - started >= this.#maxWaitMs) {
        throw new Error("memory budget: no capacity for another test process");
      }

      await Bun.sleep(POLL_MS);
    }
  }
}
