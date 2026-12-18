import { availableParallelism, freemem, totalmem } from "node:os";

const RESERVE_KB = 2 * 1024 * 1024;
const INITIAL_WORKER_KB = 256 * 1024;
const POLL_MS = 100;
const MAX_WAIT_MS = 60_000;

export class MemorySnapshot {
  readonly #availableKb: number;
  readonly #totalKb: number;
  readonly #cpus: number;

  constructor(availableKb: number, totalKb: number, cpus: number) {
    this.#availableKb = availableKb;
    this.#totalKb = totalKb;
    this.#cpus = cpus;
  }

  availableKb(): number {
    return this.#availableKb;
  }

  totalKb(): number {
    return this.#totalKb;
  }

  cpus(): number {
    return this.#cpus;
  }
}

export async function readMemorySnapshot(): Promise<MemorySnapshot> {
  const text = await readProc("/proc/meminfo");
  const match = /^MemAvailable:\s+(\d+) kB/m.exec(text);
  const totalMatch = /^MemTotal:\s+(\d+) kB/m.exec(text);
  return new MemorySnapshot(
    match?.[1] === undefined ? Math.floor(freemem() / 1024) : Number(match[1]),
    totalMatch?.[1] === undefined ? Math.floor(totalmem() / 1024) : Number(totalMatch[1]),
    availableParallelism(),
  );
}

export async function processRssKb(pid: number): Promise<number> {
  const text = await readProc(`/proc/${pid}/statm`);
  const pages = Number(text.split(" ")[1]);
  return Number.isFinite(pages) && pages > 0 ? pages * 4 : 0;
}

export function admitWorkers(input: {
  readonly requested: number;
  readonly snapshot: MemorySnapshot;
  readonly perWorkerKb: number;
  readonly reserveKb?: number;
}): number {
  const reserveKb = input.reserveKb ?? RESERVE_KB;
  const byMemory = slotCapacity(input.snapshot, input.perWorkerKb, reserveKb);
  return Math.max(1, Math.min(input.requested, input.snapshot.cpus(), byMemory));
}

export function splitWorkers(admitted: number, fileCount: number): readonly [number, number] {
  const filesAtOnce = Math.max(1, Math.min(admitted, fileCount));
  return [filesAtOnce, Math.max(1, Math.floor(admitted / filesAtOnce))];
}

export function slotCapacity(
  snapshot: MemorySnapshot,
  perWorkerKb: number,
  reserveKb: number,
): number {
  const usableKb = Math.max(0, snapshot.availableKb() - reserveKb);
  return Math.max(1, Math.floor(usableKb / Math.max(1, perWorkerKb)));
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

  perWorkerKb(): number {
    return this.#perWorkerKb;
  }

  observe(peakRssKb: number): void {
    if (peakRssKb > 0) this.#perWorkerKb = Math.max(this.#perWorkerKb, Math.ceil(peakRssKb * 1.25));
  }

  async admit(requested: number): Promise<number> {
    return admitWorkers({
      requested,
      snapshot: await this.#snapshot(),
      perWorkerKb: this.#perWorkerKb,
      reserveKb: this.#reserveKb,
    });
  }

  acquire(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new Error("memory budget: cancelled"));
    const run = this.#chain.then(() => this.waitForSlot(signal));
    this.#chain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  release(): void {
    this.#active = Math.max(0, this.#active - 1);
  }

  private async waitForSlot(signal?: AbortSignal): Promise<void> {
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

async function readProc(path: string): Promise<string> {
  try {
    return await Bun.file(path).text();
  } catch {
    return "";
  }
}
