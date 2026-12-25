export type CgroupPaths = readonly [
  limit: string,
  current: string,
  v1Limit: string,
  v1Used: string,
];

const DEFAULT_PATHS: CgroupPaths = [
  "/sys/fs/cgroup/memory.max",
  "/sys/fs/cgroup/memory.current",
  "/sys/fs/cgroup/memory/memory.limit_in_bytes",
  "/sys/fs/cgroup/memory/memory.usage_in_bytes",
];

export function boundedAvailableKb(hostKb: number, cgroupKb: number | null) {
  if (cgroupKb === null) return hostKb;

  return Math.max(0, Math.min(hostKb, cgroupKb));
}

export async function cgroupAvailableKb(paths: CgroupPaths = DEFAULT_PATHS) {
  const limit = await readNumber(paths[0]);

  if (limit !== null) {
    const used = (await readNumber(paths[1])) ?? 0;

    return Math.max(0, Math.floor((limit - used) / 1024));
  }

  const v1Limit = await readNumber(paths[2]);

  if (v1Limit === null || v1Limit > 1e15) return null;

  const v1Used = (await readNumber(paths[3])) ?? 0;

  return Math.max(0, Math.floor((v1Limit - v1Used) / 1024));
}

async function readNumber(filePath: string) {
  const value = Number((await readProc(filePath)).trim());

  return Number.isFinite(value) && value > 0 ? value : null;
}

async function readProc(filePath: string) {
  try {
    return await Bun.file(filePath).text();
  } catch {
    return "";
  }
}
