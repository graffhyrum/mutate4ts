import { availableParallelism, freemem, totalmem } from "node:os";
import { boundedAvailableKb, cgroupAvailableKb, type CgroupPaths } from "./cgroup.ts";

export const RESERVE_KB = 2 * 1024 * 1024;

export class MemorySnapshot {
  readonly #availableKb: number;
  readonly #totalKb: number;
  readonly #cpus: number;

  constructor(availableKb: number, totalKb: number, cpus: number) {
    this.#availableKb = availableKb;
    this.#totalKb = totalKb;
    this.#cpus = cpus;
  }

  availableKb() {
    return this.#availableKb;
  }

  totalKb() {
    return this.#totalKb;
  }

  cpus() {
    return this.#cpus;
  }
}

export async function readMemorySnapshot(paths?: CgroupPaths, hostAvailableKb?: number) {
  const text = await readProc("/proc/meminfo");

  const match = /^MemAvailable:\s+(\d+) kB/m.exec(text);
  const totalMatch = /^MemTotal:\s+(\d+) kB/m.exec(text);

  const hostKb =
    hostAvailableKb ?? (match?.[1] === undefined ? Math.floor(freemem() / 1024) : Number(match[1]));

  return new MemorySnapshot(
    boundedAvailableKb(hostKb, await cgroupAvailableKb(paths)),
    totalMatch?.[1] === undefined ? Math.floor(totalmem() / 1024) : Number(totalMatch[1]),
    availableParallelism(),
  );
}

export async function processRssKb(pid: number) {
  const text = await readProc(`/proc/${pid}/statm`);

  const pages = Number(text.split(" ")[1]);

  return Number.isFinite(pages) && pages > 0 ? pages * 4 : 0;
}

export function admitWorkers(input: {
  readonly requested: number;
  readonly snapshot: MemorySnapshot;
  readonly perWorkerKb: number;
  readonly reserveKb?: number;
}) {
  const reserveKb = input.reserveKb ?? RESERVE_KB;
  const byMemory = slotCapacity(input.snapshot, input.perWorkerKb, reserveKb);

  return Math.max(1, Math.min(input.requested, input.snapshot.cpus(), byMemory));
}

export function slotCapacity(snapshot: MemorySnapshot, perWorkerKb: number, reserveKb: number) {
  const usableKb = Math.max(0, snapshot.availableKb() - reserveKb);

  return Math.max(1, Math.floor(usableKb / Math.max(1, perWorkerKb)));
}

async function readProc(path: string) {
  try {
    return await Bun.file(path).text();
  } catch {
    return "";
  }
}
